"""Agent 会话上下文隔离测试。

面板自由会话与聊天房间作业共用 ``agent_jobs`` 与 ``AgentSession``，
必须保证两件事：

- 面板作业列表不混入房间作业与触发器作业（来源维度隔离）；
- 房间内同一成员的多轮 @ 复用同一会话，借 ``AgentSession.summary`` 续接上下文；
  面板会话互不串味。
"""
import uuid

import pytest
from sqlalchemy import select

from app.models.agent import AgentJob, AgentSession
from app.services.agent.agent_service import AgentService
from app.services.realtime.chat_service import ChatService
from app.services.realtime.room_service import RoomService


@pytest.fixture(autouse=True)
def _no_inline_queue(monkeypatch):
    """入队空转：只验证落库与会话归属，不真实跑后台执行。"""

    class _NoopQueue:
        async def enqueue(self, job_id, provider=None):  # noqa: ARG002
            return None

    import app.services.agent.queue as queue_mod

    async def _fake_get_queue():
        return _NoopQueue()

    monkeypatch.setattr(queue_mod, "get_job_queue", _fake_get_queue)


@pytest.fixture(autouse=True)
def _bridge_provider(monkeypatch):
    """桥接创建作业前有 provider 预检，注入占位 provider 满足预检。"""
    from app.services.agent import providers as providers_mod

    class _PlaceholderProvider:
        name = "placeholder"
        model = "placeholder"

        async def complete(self, messages, tools, *, on_delta=None):  # noqa: ARG001
            raise AssertionError("会话隔离测试不应真实调用 provider")

    monkeypatch.setattr(
        providers_mod, "_provider_override", _PlaceholderProvider(), raising=False
    )


async def _make_session(db, user, repo, title):
    session = AgentSession(user_id=user.id, repository_id=repo.id, title=title)
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return session


async def _make_job(db, user, repo, session, *, source_room_id=None, origin="user"):
    job = AgentJob(
        session_id=session.id,
        repository_id=repo.id,
        user_id=user.id,
        status="succeeded",
        prompt="测试问题",
        source_room_id=source_room_id,
        origin=origin,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return job


class TestPanelJobListIsolation:
    @pytest.mark.asyncio
    async def test_list_jobs_excludes_room_and_trigger_jobs(
        self, async_db, async_test_user, async_test_repo
    ):
        """面板列表只含 source_room_id 为空且 origin=user 的自由会话作业。"""
        panel_session = await _make_session(
            async_db, async_test_user, async_test_repo, "面板"
        )
        room_session = await _make_session(
            async_db, async_test_user, async_test_repo, "房间"
        )
        trigger_session = await _make_session(
            async_db, async_test_user, async_test_repo, "触发器"
        )
        panel = await _make_job(
            async_db, async_test_user, async_test_repo, panel_session
        )
        room = await _make_job(
            async_db,
            async_test_user,
            async_test_repo,
            room_session,
            source_room_id=uuid.uuid4(),
        )
        trigger = await _make_job(
            async_db,
            async_test_user,
            async_test_repo,
            trigger_session,
            origin="trigger",
        )

        jobs = await AgentService().list_jobs(
            async_db, async_test_user, async_test_repo.id, limit=100
        )
        ids = {j.id for j in jobs}
        assert panel.id in ids
        assert room.id not in ids
        assert trigger.id not in ids


class TestRoomSessionReuse:
    @pytest.mark.asyncio
    async def test_same_room_and_user_reuses_session(
        self, async_db, async_test_user, async_test_repo, agent_enabled
    ):
        """同一成员在同一房间多轮 @ 复用同一会话，面板会话不复用。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        await ChatService.send_message(
            async_db, room.id, async_test_user.id, "@kustos-agent 第一轮问题"
        )
        await ChatService.send_message(
            async_db, room.id, async_test_user.id, "@kustos-agent 第二轮问题"
        )
        jobs = (
            await async_db.execute(
                select(AgentJob)
                .where(AgentJob.source_room_id == room.id)
                .order_by(AgentJob.created_at)
            )
        ).scalars().all()
        assert len(jobs) == 2
        assert jobs[0].session_id == jobs[1].session_id

        # 面板会话（source_room_id=None）是独立的一条
        panel = await AgentService().create_job(
            async_db, async_test_user, async_test_repo.id, "面板里的问题"
        )
        assert panel.session_id != jobs[0].session_id

    @pytest.mark.asyncio
    async def test_different_users_in_same_room_have_separate_sessions(
        self,
        async_db,
        async_test_user,
        async_test_user2,
        async_test_repo,
        agent_enabled,
    ):
        """房间续接按「房间 + 提问人」隔离：不同成员各用一条会话。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        await RoomService.join_room(async_db, room.id, async_test_user2.id)

        await ChatService.send_message(
            async_db, room.id, async_test_user.id, "@kustos-agent 成员一的问题"
        )
        await ChatService.send_message(
            async_db, room.id, async_test_user2.id, "@kustos-agent 成员二的问题"
        )
        jobs = (
            await async_db.execute(
                select(AgentJob).where(AgentJob.source_room_id == room.id)
            )
        ).scalars().all()
        assert len(jobs) == 2
        by_user = {j.user_id: j.session_id for j in jobs}
        assert async_test_user.id in by_user
        assert async_test_user2.id in by_user
        assert by_user[async_test_user.id] != by_user[async_test_user2.id]
