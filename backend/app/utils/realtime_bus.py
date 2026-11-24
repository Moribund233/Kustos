"""
实时广播总线（跨 worker WebSocket 投递）

采用 **Hybrid** 策略：发送方先在本地 manager 直投，再经 Redis
``publish`` 广播；各 worker 的订阅循环收到后跳过 ``origin``（本进程）回声，
只投递给本进程持有的连接。因此每条消息对每个连接恰好投递一次。

Redis 不可用时 ``start()`` 返回 False，行为退化为纯进程内广播（与旧版一致），
不影响业务。恢复有两条自愈路径：

1. 后台守护任务周期检查订阅状态，在冷却窗外自动重建订阅——覆盖「退化后
   一直无人发消息、``publish`` 永远不触发惰性重连」的场景（2026-11 事故）；
2. ``publish()`` 按冷却窗惰性重连，作为守护周期之外的即时补救。

两条路径都无需重启进程，且都复用 ``utils.redis_client`` 的重连冷却窗。
"""
import asyncio
import json
import logging
import time
import uuid
from typing import Any, Dict, Optional

from app.utils.degraded import registry as degraded
from app.utils import redis_client

logger = logging.getLogger(__name__)

# 进程唯一标识：订阅端据此跳过本进程发布的消息，避免重复投递
WORKER_ID = uuid.uuid4().hex

#: 总线启动失败时的降级说明（三处失败路径共用；自愈有后台守护 + publish 惰性重连）
_START_DEGRADED_DETAIL = (
    "跨 worker WS 消息丢失（仅本进程连接可收）；Redis 恢复后自动重建订阅"
)

#: 后台自愈守护的检查周期（秒）。守护只做轻量 is_running 判断，非运行且过
#: redis_client 重连冷却窗才尝试重建订阅，故周期短于冷却窗也不会过度建连。
HEAL_CHECK_INTERVAL = 10.0


def _decode_target(scope: str, raw: Optional[str]):
    """通道里 target 统一以字符串传输；能解析为 UUID 时还原（匹配索引键类型）"""
    if raw is None or scope == "broadcast":
        return None
    try:
        return uuid.UUID(str(raw))
    except (ValueError, AttributeError, TypeError):
        return raw


class RealtimeBus:
    """基于 Redis pub/sub 的跨 worker 广播总线"""

    def __init__(self, manager=None):
        self._manager = manager
        self._client = None
        self._pubsub_client = None
        self._pubsub = None
        self._task: Optional[asyncio.Task] = None
        self._running = False
        # 后台自愈守护任务（独立于订阅循环，随 start/stop 启停）
        self._heal_task: Optional[asyncio.Task] = None
        # 启动互斥 + 惰性重连冷却（publish / 守护自愈共用）
        self._start_lock = asyncio.Lock()
        self._last_start_attempt = 0.0
        # 运维观测计数
        self.published = 0
        self.publish_failures = 0
        self.received = 0
        self.dispatch_failures = 0
        self.last_error: Optional[str] = None

    def stats(self) -> Dict[str, Any]:
        return {
            "running": self._running,
            "heal_running": self._heal_task is not None and not self._heal_task.done(),
            "published": self.published,
            "publish_failures": self.publish_failures,
            "received": self.received,
            "dispatch_failures": self.dispatch_failures,
            "last_error": self.last_error,
        }

    def bind(self, manager) -> None:
        """绑定连接管理器并注入总线引用"""
        self._manager = manager
        manager.set_bus(self)

    @property
    def is_running(self) -> bool:
        return self._running

    async def start(self) -> bool:
        """启动订阅循环；Redis 不可用时返回 False（退化为进程内）并登记降级

        幂等：已在运行时直接返回 True。启动过程加互斥锁，避免并发
        ``start()``（lifespan、惰性自愈与后台守护可能同时触发）重复建订阅连接。

        无论本次是否成功建订阅，都确保后台自愈守护在运行——否则启动期 Redis
        不可达而退化为进程内后，若一直无人发消息，将没有任何机制重建订阅。
        """
        self._ensure_heal_task()
        if self._running:
            degraded.clear("realtime_bus")
            return True
        async with self._start_lock:
            if self._running:
                degraded.clear("realtime_bus")
                return True
            return await self._start_locked()

    def _ensure_heal_task(self) -> None:
        """确保后台自愈守护任务存在且未结束（幂等，多次调用只建一个）"""
        if self._heal_task is not None and not self._heal_task.done():
            return
        self._heal_task = asyncio.create_task(self._heal_loop())

    async def _heal_loop(self) -> None:
        """后台自愈守护：周期检查订阅状态，退化后在冷却窗外自动重建。

        覆盖 ``publish`` 惰性重连无法覆盖的场景——退化后若无任何消息发布，
        ``_ensure_started()`` 永不被调用，订阅会永久停在 in-process。守护只做
        轻量 ``is_running`` 判断，未运行才调 ``_ensure_started()``（它内含冷却窗
        守卫，不会在 Redis 持续不可达时每周期都建连）。
        """
        try:
            while True:
                await asyncio.sleep(HEAL_CHECK_INTERVAL)
                if self._running:
                    continue
                try:
                    await self._ensure_started()
                except Exception as exc:  # noqa: BLE001 — 单次失败不影响守护
                    logger.warning("RealtimeBus 自愈守护重建失败: %s", exc)
        except asyncio.CancelledError:
            pass

    async def _start_locked(self) -> bool:
        client = await redis_client.get_redis()
        if client is None:
            logger.warning("RealtimeBus: Redis 不可用，跨 worker 广播退化为进程内")
            degraded.set("realtime_bus", "in-process", _START_DEGRADED_DETAIL)
            return False
        pubsub_client = await redis_client.create_pubsub_client()
        if pubsub_client is None:
            logger.warning("RealtimeBus: pub/sub 连接创建失败，退化为进程内")
            degraded.set("realtime_bus", "in-process", _START_DEGRADED_DETAIL)
            return False

        self._client = client
        self._pubsub_client = pubsub_client
        self._pubsub = pubsub_client.pubsub()
        try:
            await self._pubsub.psubscribe(redis_client.ws_pattern())
        except Exception as exc:  # noqa: BLE001 — 订阅失败即退化
            logger.warning("RealtimeBus: 订阅失败，退化为进程内: %s", exc)
            await self._teardown_pubsub()
            degraded.set("realtime_bus", "in-process", _START_DEGRADED_DETAIL)
            return False

        self._running = True
        self._task = asyncio.create_task(self._listen())
        degraded.clear("realtime_bus")
        logger.info("RealtimeBus 已启动，订阅 %s", redis_client.ws_pattern())
        return True

    async def _ensure_started(self) -> None:
        """惰性自愈：未运行且已过冷却窗时重试 ``start()``。

        两个调用方共用本方法及其冷却守卫：``publish()``（消息触发的即时补救）
        与 ``_heal_loop()``（后台守护的周期重建）。复用 ``utils.redis_client``
        的重连冷却节奏——Redis 启动时不可达、之后恢复的场景下无需重启进程；
        冷却窗内不重复尝试，避免 Redis 持续不可达时每个请求/周期都建连。

        ``_last_start_attempt`` 的初值 ``0.0`` 表示「从未尝试过」，必须按真值
        判断——否则机器/容器开机不足一个冷却窗时 ``monotonic() - 0.0`` 也小于
        冷却窗，首次发布就会被误挡掉（与 ``redis_client`` 的守卫写法保持一致）。
        """
        if self._running:
            return
        now = time.monotonic()
        if self._last_start_attempt and (
            now - self._last_start_attempt
        ) < redis_client.reconnect_cooldown():
            return
        self._last_start_attempt = now
        try:
            await self.start()
        except Exception as exc:  # noqa: BLE001 — 自愈失败不影响本地直投
            logger.warning("RealtimeBus 惰性重连失败: %s", exc)

    async def stop(self) -> None:
        """停止订阅循环与自愈守护，并释放 pub/sub 连接"""
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
            self._task = None
        if self._heal_task is not None:
            self._heal_task.cancel()
            try:
                await self._heal_task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
            self._heal_task = None
        await self._teardown_pubsub()
        self._client = None

    async def _teardown_pubsub(self) -> None:
        if self._pubsub is not None:
            try:
                await self._pubsub.punsubscribe()
                await self._pubsub.close()
            except Exception:  # noqa: BLE001
                pass
            self._pubsub = None
        if self._pubsub_client is not None:
            try:
                await self._pubsub_client.aclose()
            except Exception:  # noqa: BLE001
                pass
            self._pubsub_client = None

    async def publish(self, scope: str, target_id, message: Dict[str, Any],
                      exclude_user_id=None) -> None:
        """发布消息到其他 worker（本地直投由 manager 负责）"""
        if self._client is None:
            # 启动失败后 Redis 恢复：按冷却窗惰性重连，避免永久退化为进程内
            await self._ensure_started()
            if self._client is None:
                return
        payload = {
            "origin": WORKER_ID,
            "scope": scope,
            "target": None if target_id is None else str(target_id),
            "exclude_user_id": None if exclude_user_id is None else str(exclude_user_id),
            "message": message,
        }
        try:
            await self._client.publish(
                redis_client.ws_channel(scope, target_id),
                json.dumps(payload, ensure_ascii=False, default=str),
            )
            self.published += 1
        except Exception as exc:  # noqa: BLE001 — 发布失败不影响本地投递
            self.publish_failures += 1
            self.last_error = str(exc)
            logger.warning("RealtimeBus 发布失败 scope=%s: %s", scope, exc)

    async def _listen(self) -> None:
        while self._running:
            try:
                msg = await self._pubsub.get_message(
                    ignore_subscribe_messages=True, timeout=1.0
                )
                if msg is None or msg.get("type") != "pmessage":
                    continue
                await self._dispatch_raw(msg.get("data"))
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001 — 循环自愈
                logger.warning("RealtimeBus 订阅循环异常，1s 后重试: %s", exc)
                await asyncio.sleep(1.0)

    async def _dispatch_raw(self, raw) -> None:
        try:
            payload = json.loads(raw)
        except (ValueError, TypeError):
            return
        if not isinstance(payload, dict):
            return
        if payload.get("origin") == WORKER_ID:
            return  # 本进程已直投，跳过回声
        scope = payload.get("scope")
        message = payload.get("message")
        if not scope or message is None:
            return
        target = _decode_target(scope, payload.get("target"))
        exclude_raw = payload.get("exclude_user_id")
        exclude = _decode_target("user", exclude_raw) if exclude_raw else None
        try:
            await self.deliver(scope, target, message, exclude)
            self.received += 1
        except Exception as exc:  # noqa: BLE001 — 单条投递失败不影响订阅循环
            self.dispatch_failures += 1
            self.last_error = str(exc)
            logger.warning("RealtimeBus 投递失败 scope=%s: %s", scope, exc)

    async def deliver(self, scope: str, target_id, message: Dict[str, Any],
                      exclude_user_id=None) -> int:
        """投递到本进程连接（订阅循环调用；不再次 publish）"""
        if self._manager is None:
            return 0
        if scope == "user":
            return await self._manager._deliver_user(target_id, message)
        if scope == "room":
            return await self._manager._deliver_room(target_id, message, exclude_user_id)
        if scope == "repository":
            return await self._manager._deliver_repository(target_id, message, exclude_user_id)
        if scope == "broadcast":
            return await self._manager._deliver_broadcast(message)
        logger.warning("RealtimeBus 未知 scope: %s", scope)
        return 0


# 全局单例（由 lifespan 绑定 manager 并启停）
bus = RealtimeBus()
