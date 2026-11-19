"""
WebSocket 日志消息处理器

处理日志订阅相关的 WebSocket 消息。日志管道（缓冲区 / 订阅管理器 /
``logging.Handler``）在 ``utils.ws_log_handler``——``utils.logging`` 要挂
这个 Handler，故实现在更低层；本模块只保留协议侧的订阅、退订、统计入口。
"""
from typing import Any, Dict

from app.utils.ws_log_handler import get_websocket_log_handler
from app.utils.ws_manager import Connection


async def handle_subscribe_logs(connection: Connection, data: Dict[str, Any]) -> None:
    """
    处理日志订阅请求

    日志流属管理面数据，仅管理员可订阅：匿名或非管理员连接一律拒绝。
    `/ws/logs` 与通用 `/ws/` 均经此处理器，故权限校验放在此处兜底。

    Args:
        connection: WebSocket 连接
        data: 消息数据，包含 filters
    """
    if not connection.metadata.get("is_admin", False):
        await connection.send({
            "type": "error",
            "error": "Admin permission required for log stream"
        })
        return

    handler = get_websocket_log_handler()
    filters = data.get("filters", {})

    levels = filters.get("levels") or None
    loggers = filters.get("loggers")
    keywords = filters.get("keywords")

    await handler.subscription_manager.subscribe(
        connection,
        levels=levels,
        loggers=loggers,
        keywords=keywords
    )

    # 发送确认
    await connection.send({
        "type": "logs_subscribed",
        "filters": {
            "levels": levels,
            "loggers": loggers,
            "keywords": keywords
        }
    })

    # 发送最近的历史日志
    #
    # 历史必须按**同一套过滤器**筛选，否则订阅 ERROR 后的首屏仍会灌满 INFO：
    # 实时帧按过滤器放行，而历史帧全量回放，两者口径不一致。
    # ``levels`` 为 None/空表示不过滤（「全部级别」）；单级别下推给 buffer，
    # 多级别在 Python 侧过滤。
    history_count = data.get("history_count", 50)
    level_filter = levels[0] if levels and len(levels) == 1 else None
    recent_logs = await handler.buffer.get_recent(
        count=history_count, level=level_filter
    )
    if levels and len(levels) > 1:
        allowed = {item.upper() for item in levels}
        recent_logs = [log for log in recent_logs if log.level.upper() in allowed]

    if recent_logs:
        await connection.send({
            "type": "log_history",
            "logs": [
                {
                    "timestamp": log.timestamp,
                    "level": log.level,
                    "logger": log.logger,
                    "message": log.message
                }
                for log in recent_logs
            ],
            "total": len(recent_logs)
        })


async def handle_unsubscribe_logs(connection: Connection, data: Dict[str, Any]) -> None:
    """处理取消订阅请求"""
    handler = get_websocket_log_handler()
    await handler.subscription_manager.unsubscribe(connection)

    await connection.send({
        "type": "logs_unsubscribed"
    })


async def handle_get_log_stats(connection: Connection, data: Dict[str, Any]) -> None:
    """处理获取日志统计请求（仅管理员）"""
    if not connection.metadata.get("is_admin", False):
        await connection.send({
            "type": "error",
            "error": "Admin permission required for log stream"
        })
        return

    handler = get_websocket_log_handler()
    stats = await handler.buffer.get_stats()

    await connection.send({
        "type": "log_stats",
        "stats": stats
    })
