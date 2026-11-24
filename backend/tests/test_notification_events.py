"""通知收件人解析与事件投递

只覆盖两类容易出错、且改一次影响全部事件的地方：

1. **收件人集合**——广播（watcher）与定向（成员/明确指名）规则不同，
   去重与「不给发起者发自己刚做的事」必须成立；
2. **偏好折算**——事件类型到偏好开关的映射，以及「开关关掉就不写库」。
"""
import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.notification import Notification
from app.models.repository_member import RepositoryMember
from app.models.watcher import Watcher
from app.services.messaging import (
    notification_events,
    notification_preference_service,
    notification_recipients,
    notification_service,
)


async def _add_watcher(db: AsyncSession, repo_id: uuid.UUID, user_id: uuid.UUID) -> None:
    db.add(Watcher(repository_id=repo_id, user_id=user_id))
    await db.commit()


async def _add_member(
    db: AsyncSession, repo_id: uuid.UUID, user_id: uuid.UUID, role: str = "developer",
) -> None:
    db.add(RepositoryMember(repository_id=repo_id, user_id=user_id, role=role, is_active=True))
    await db.commit()


async def _notifications_for(db: AsyncSession, user_id: uuid.UUID) -> list[Notification]:
    from sqlalchemy import select

    result = await db.execute(
        select(Notification).filter(Notification.user_id == user_id)
    )
    return list(result.scalars())


# ----------------------------------------------------------------------
# 收件人解析
# ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resolve_watchers_excludes_actor(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    await _add_watcher(async_db, async_test_repo.id, async_test_user.id)
    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    watchers = await notification_recipients.resolve_watchers(
        async_db, async_test_repo.id, exclude_user_id=async_test_user.id
    )

    assert watchers == [async_test_user2.id]


@pytest.mark.asyncio
async def test_resolve_members_skips_inactive_account(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    await _add_member(async_db, async_test_repo.id, async_test_user2.id)

    members = await notification_recipients.resolve_members(async_db, async_test_repo.id)

    assert members == [async_test_user2.id]

    # 停用账号登不上，通知只会堆在库里
    async_test_user2.is_active = False
    await async_db.commit()
    assert await notification_recipients.resolve_members(async_db, async_test_repo.id) == []


@pytest.mark.asyncio
async def test_resolve_recipients_dedupes_and_drops_actor(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    """同一个人既是明确指名又是 watcher 时只出现一次；发起者被剔除。"""
    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    people = await notification_recipients.resolve_recipients(
        async_db,
        async_test_repo.id,
        explicit=[async_test_user2.id, async_test_user2.id, async_test_user.id],
        include_watchers=True,
        exclude_user_id=async_test_user.id,
    )

    assert people == [async_test_user2.id]


@pytest.mark.asyncio
async def test_resolve_recipients_without_watchers_ignores_them(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    """定向事件不应把关注者一并拉进来——否则「指派给你」会变成全员广播。"""
    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    people = await notification_recipients.resolve_recipients(
        async_db,
        async_test_repo.id,
        explicit=[async_test_user.id],
        include_watchers=False,
    )

    assert people == [async_test_user.id]


# ----------------------------------------------------------------------
# @提及解析
# ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_parse_mentions_only_accepts_repo_members(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    """正文里 @ 一个非成员不应产生通知——否则任何人都能给全站推送。"""
    await _add_member(async_db, async_test_repo.id, async_test_user2.id)

    found = await notification_recipients.parse_mentions(
        async_db,
        f"@{async_test_user2.username} 请看下，另外 @{async_test_user.username} 也不相关",
        repository_id=async_test_repo.id,
    )

    # 只有成员 user2 命中；user 是仓库 owner 但没成员行，故不在结果里
    assert found == [async_test_user2.id]


@pytest.mark.asyncio
async def test_parse_mentions_preserves_order_and_dedupes(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    await _add_member(async_db, async_test_repo.id, async_test_user.id)
    await _add_member(async_db, async_test_repo.id, async_test_user2.id)

    found = await notification_recipients.parse_mentions(
        async_db,
        f"@{async_test_user2.username} 和 @{async_test_user.username}，再说一次 @{async_test_user2.username}",
        repository_id=async_test_repo.id,
    )

    assert found == [async_test_user2.id, async_test_user.id]


@pytest.mark.asyncio
async def test_parse_mentions_ignores_email_addresses(async_db: AsyncSession, async_test_user, async_test_repo):
    """``foo@bar`` 里的 @ 不是提及；否则每条带邮箱的评论都会误发。"""
    found = await notification_recipients.parse_mentions(
        async_db, "联系 async_testuser@example.com", repository_id=async_test_repo.id
    )
    assert found == []


@pytest.mark.asyncio
async def test_parse_mentions_handles_empty(async_db: AsyncSession, async_test_repo):
    assert await notification_recipients.parse_mentions(async_db, None, repository_id=async_test_repo.id) == []
    assert await notification_recipients.parse_mentions(async_db, "", repository_id=async_test_repo.id) == []


# ----------------------------------------------------------------------
# 偏好折算
# ----------------------------------------------------------------------


def test_event_preference_mapping_covers_concrete_types():
    """具体事件要先折算成偏好表的五个粗粒度开关。"""
    assert notification_preference_service.EVENT_PREFERENCE_KEY["review_requested"] == "pr_review"
    assert notification_preference_service.EVENT_PREFERENCE_KEY["pr_comment"] == "issue_comment"
    assert notification_preference_service.EVENT_PREFERENCE_KEY["pr_merged"] == "pr_merge"
    assert notification_preference_service.EVENT_PREFERENCE_KEY["release_published"] == "release"
    assert notification_preference_service.EVENT_PREFERENCE_KEY["mention"] == "mention"


# ----------------------------------------------------------------------
# 事件投递
# ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_dispatch_writes_one_row_per_recipient(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    delivered = await notification_events._dispatch(
        async_db,
        [async_test_user.id, async_test_user2.id],
        type="pr_merged",
        title="Merged #1",
        message="merged",
        repository_id=async_test_repo.id,
    )

    assert delivered == 2
    assert len(await _notifications_for(async_db, async_test_user.id)) == 1
    assert len(await _notifications_for(async_db, async_test_user2.id)) == 1


@pytest.mark.asyncio
async def test_dispatch_skips_actor(async_db: AsyncSession, async_test_user, async_test_repo):
    delivered = await notification_events._dispatch(
        async_db,
        [async_test_user.id],
        type="pr_merged",
        title="Merged #1",
        message="merged",
        repository_id=async_test_repo.id,
        actor_id=async_test_user.id,
    )

    assert delivered == 0
    assert await _notifications_for(async_db, async_test_user.id) == []


@pytest.mark.asyncio
async def test_dispatch_respects_in_app_preference(async_db: AsyncSession, async_test_user, async_test_repo):
    """关掉站内开关后铃铛不该亮：整条通知都不写库。"""
    await notification_preference_service.update_preferences(
        async_db, user_id=async_test_user.id, in_app_on_pr_review=False
    )

    delivered = await notification_events._dispatch(
        async_db,
        [async_test_user.id],
        type="pr_review_submitted",
        title="Review",
        message="approved",
        repository_id=async_test_repo.id,
    )

    assert delivered == 0
    assert await _notifications_for(async_db, async_test_user.id) == []


@pytest.mark.asyncio
async def test_dispatch_swallows_create_errors(async_db: AsyncSession, async_test_user, async_test_repo, monkeypatch):
    """通知失败不能把主业务带崩：事件层一律吞掉异常。"""
    async def boom(**_kwargs):
        raise RuntimeError("db exploded")

    monkeypatch.setattr(notification_events, "create_notification", boom)

    delivered = await notification_events._dispatch(
        async_db,
        [async_test_user.id],
        type="issue_comment",
        title="x",
        message="y",
    )

    assert delivered == 0


# ----------------------------------------------------------------------
# 跳转字段
# ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_response_carries_repository_path(async_db: AsyncSession, async_test_user, async_test_repo):
    """前端靠 repository_path 拼地址；缺了就只能不可点。"""
    payload = await notification_service.create_notification(
        async_db,
        user_id=async_test_user.id,
        type="mention",
        title="hi",
        message="there",
        repository_id=async_test_repo.id,
    )

    assert payload["repository_path"] == async_test_repo.path
