"""Agent 写工具审批的授权测试。

团队聊天里 @kustos-agent 唤醒的作业由提问人创建，但复核人可能是房间管理员
或仓库管理员。审批不再只认作业创建者本人，本文件覆盖放宽后的裁决：

- 创建者本人可批（既有行为回归）
- 仓库管理员（owner/admin 写角色）可代批
- 房间 admin 可代批（来源房间）
- 无关联的普通成员不可批
- 非房间成员不可批
- 审批仍要求作业处于 awaiting_approval
"""
import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import select

from app.core.exception import NotFoundException
from app.models.agent import AgentJob, AgentSession
from app.models.repository_member import RepositoryMember
from app.models.realtime_room import RoomMember
from app.models.user import User
from app.services.agent.agent_service import (
    APPROVAL_APPROVED,
    AgentService,
)
from app.services.realtime.room_service import RoomService


@pytest.fixture(autouse=True)
def _no_inline_queue(monkeypatch):
    """入队空转：审批只验证落库与状态，不真实跑后台执行。"""

    class _NoopQueue:
        async def enqueue(self, job_id, provider=None):  # noqa: ARG002
            return None

    import app.services.agent.queue as queue_mod

    async def _fake_get_queue():
        return _NoopQueue()

    monkeypatch.setattr(queue_mod, "get_job_queue", _fake_get_queue)


async def _make_job(async_db, owner, repo, *, source_room_id=None):
    session = AgentSession(user_id=owner.id, repository_id=repo.id, title="审批授权测试")
    async_db.add(session)
    await async_db.commit()
    await async_db.refresh(session)
    job = AgentJob(
        session_id=session.id,
        repository_id=repo.id,
        user_id=owner.id,
        status="awaiting_approval",
        prompt="帮我把改动提交上去",
        source_room_id=source_room_id,
    )
    async_db.add(job)
    await async_db.commit()
    await async_db.refresh(job)
    return job


class TestResolveApprovalAuthorization:
    @pytest.mark.asyncio
    async def test_creator_can_approve(self, async_db, async_test_user, async_test_repo):
        """创建者本人可批准（回归既有行为）。"""
        job = await _make_job(async_db, async_test_user, async_test_repo)
        await AgentService().resolve_approval(
            async_db, async_test_user, job.id, APPROVAL_APPROVED
        )
        await async_db.refresh(job)
        assert job.status == "queued"

    @pytest.mark.asyncio
    async def test_repo_admin_can_approve_on_behalf(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """仓库管理员（写角色 developer）可代批他人创建的作业。"""
        job = await _make_job(async_db, async_test_user, async_test_repo)
        async_db.add(
            RepositoryMember(
                repository_id=async_test_repo.id,
                user_id=async_another_user.id,
                role="developer",
                is_active=True,
            )
        )
        await async_db.commit()

        await AgentService().resolve_approval(
            async_db, async_another_user, job.id, APPROVAL_APPROVED
        )
        await async_db.refresh(job)
        assert job.status == "queued"

    @pytest.mark.asyncio
    async def test_room_admin_can_approve_on_behalf(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """来源房间的 admin 可代批；普通仓库成员（只读）也能被房间角色抬升。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        job = await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        async_db.add(
            RoomMember(
                room_id=room.id,
                user_id=async_another_user.id,
                role="admin",
                joined_at=datetime.now(timezone.utc),
            )
        )
        await async_db.commit()

        await AgentService().resolve_approval(
            async_db, async_another_user, job.id, APPROVAL_APPROVED
        )
        await async_db.refresh(job)
        assert job.status == "queued"

    @pytest.mark.asyncio
    async def test_unrelated_member_cannot_approve(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """既非创建者、也无仓库写权限、也非房间管理员 → 无权。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        job = await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        # 只读仓库成员 + 普通房间成员
        async_db.add(
            RepositoryMember(
                repository_id=async_test_repo.id,
                user_id=async_another_user.id,
                role="readonly",
                is_active=True,
            )
        )
        async_db.add(
            RoomMember(
                room_id=room.id,
                user_id=async_another_user.id,
                role="member",
                joined_at=datetime.now(timezone.utc),
            )
        )
        await async_db.commit()

        # 无权限统一按「作业不存在」处理，避免泄露他人作业是否存在
        with pytest.raises(NotFoundException):
            await AgentService().resolve_approval(
                async_db, async_another_user, job.id, APPROVAL_APPROVED
            )
        await async_db.refresh(job)
        assert job.status == "awaiting_approval"

    @pytest.mark.asyncio
    async def test_non_member_cannot_approve(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """完全无关的用户既拿不到仓库写权限也不在房间 → 无权。"""
        job = await _make_job(async_db, async_test_user, async_test_repo)
        # 无权限统一按「作业不存在」处理，避免泄露他人作业是否存在
        with pytest.raises(NotFoundException):
            await AgentService().resolve_approval(
                async_db, async_another_user, job.id, APPROVAL_APPROVED
            )

    @pytest.mark.asyncio
    async def test_missing_job_still_not_found(
        self, async_db, async_test_user, async_test_repo
    ):
        """放权不等于泄露作业存在性：不存在的作业仍是 NotFound。"""
        with pytest.raises(NotFoundException):
            await AgentService().resolve_approval(
                async_db, async_test_user, uuid.uuid4(), APPROVAL_APPROVED
            )


class TestListPendingApprovals:
    """待批作业发现：与裁决同口径，看得到的才批得动。"""

    @pytest.mark.asyncio
    async def test_creator_and_room_admin_see_pending_job(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """创建者与房间 admin 都能在房间里看到该待批作业。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        job = await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        async_db.add(
            RoomMember(
                room_id=room.id,
                user_id=async_another_user.id,
                role="admin",
                joined_at=datetime.now(timezone.utc),
            )
        )
        await async_db.commit()

        svc = AgentService()
        mine = await svc.list_pending_approvals(
            async_db, async_test_user, async_test_repo.id, room.id
        )
        assert [j.id for j in mine] == [job.id]
        delegated = await svc.list_pending_approvals(
            async_db, async_another_user, async_test_repo.id, room.id
        )
        assert [j.id for j in delegated] == [job.id]

    @pytest.mark.asyncio
    async def test_unrelated_member_does_not_see_pending_job(
        self, async_db, async_test_user, async_another_user, async_test_repo
    ):
        """普通房间成员看不到他人待批作业（不泄露存在性）。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        async_db.add(
            RoomMember(
                room_id=room.id,
                user_id=async_another_user.id,
                role="member",
                joined_at=datetime.now(timezone.utc),
            )
        )
        await async_db.commit()

        jobs = await AgentService().list_pending_approvals(
            async_db, async_another_user, async_test_repo.id, room.id
        )
        assert jobs == []

    @pytest.mark.asyncio
    async def test_other_room_and_terminal_jobs_excluded(
        self, async_db, async_test_user, async_test_repo
    ):
        """只返回本房间、仍待批的作业。"""
        room = await RoomService.create_room(
            async_db, async_test_repo.id, "general", async_test_user.id
        )
        job = await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        # source_room_id 无外键，随便给个别的房间 id 即可验证过滤
        await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=uuid.uuid4()
        )
        done = await _make_job(
            async_db, async_test_user, async_test_repo, source_room_id=room.id
        )
        done.status = "succeeded"
        await async_db.commit()

        jobs = await AgentService().list_pending_approvals(
            async_db, async_test_user, async_test_repo.id, room.id
        )
        assert [j.id for j in jobs] == [job.id]
