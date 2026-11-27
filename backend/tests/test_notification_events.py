"""通知收件人解析与事件投递

只覆盖两类容易出错、且改一次影响全部事件的地方：

1. **收件人集合**——广播（watcher）与定向（成员/明确指名）规则不同，
   去重与「不给发起者发自己刚做的事」必须成立；
2. **偏好折算**——事件类型到偏好开关的映射，以及「开关关掉就不写库」。
"""
from tests.test_helpers import make_number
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
async def test_parse_mentions_only_accepts_repo_members(
    async_db: AsyncSession, async_test_user, async_test_user2, async_another_user, async_test_repo
):
    """正文里 @ 一个既非成员也非 owner 的人不应产生通知——否则任何人都能给全站推送。"""
    await _add_member(async_db, async_test_repo.id, async_test_user2.id)

    found = await notification_recipients.parse_mentions(
        async_db,
        f"@{async_test_user2.username} 请看下，另外 @{async_another_user.username} 也不相关",
        repository_id=async_test_repo.id,
    )

    # 只有成员 user2 命中；async_another 既非成员也非 owner，故不在结果里
    assert found == [async_test_user2.id]


@pytest.mark.asyncio
async def test_parse_mentions_accepts_repo_owner(
    async_db: AsyncSession, async_test_user, async_test_repo
):
    """owner 未必有 RepositoryMember 行，但在评论里 @ 仓库主必须能通知到。"""
    found = await notification_recipients.parse_mentions(
        async_db, f"@{async_test_user.username} 帮忙看下", repository_id=async_test_repo.id
    )

    assert found == [async_test_user.id]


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


@pytest.mark.asyncio
async def test_notification_list_carries_navigation_fields(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    """铃铛读的是列表接口：列表项不补跳转字段，点通知就永远不跳。"""
    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)
    await notification_events.notify_pull_request_opened(
        async_db,
        repository_id=async_test_repo.id,
        pr_id=uuid.uuid4(),
        pr_number=make_number(7),
        title="Fix",
        actor_id=async_test_user.id,
        actor_username=async_test_user.username,
    )

    page = await notification_service.get_user_notifications(
        async_db, async_test_user2.id
    )

    assert page["total"] == 1
    assert page["notifications"][0]["repository_path"] == async_test_repo.path


# ----------------------------------------------------------------------
# 业务事件接线（真调 service）
#
# 事件层一律吞异常，所以「service 里那行调用写错/漏写」不会让任何测试变红——
# 必须从业务入口打进来，再回查收件人的通知表。
# ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_issue_notifies_watchers(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    from app.services.collaboration import issue_service

    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    issue = await issue_service.create_issue(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        title="Crash on startup",
    )

    rows = await _notifications_for(async_db, async_test_user2.id)
    assert [row.type for row in rows] == ["issue_opened"]
    assert rows[0].repository_id == async_test_repo.id
    assert rows[0].target_type == "issue"
    assert str(rows[0].target_id) == str(issue["id"])
    # 自己开的不给自己发
    assert await _notifications_for(async_db, async_test_user.id) == []


@pytest.mark.asyncio
async def test_create_issue_comment_notifies_author_and_mentioned(
    async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo,
):
    """评论走两条路：事件型 issue_comment 给作者，mention 给被 @ 的人。"""
    from app.services.collaboration import issue_service

    await _add_member(async_db, async_test_repo.id, async_test_user2.id)
    issue = await issue_service.create_issue(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        title="Slowness",
    )

    await issue_service.create_issue_comment(
        async_db,
        repository_id=async_test_repo.id,
        issue_number=issue["issue_number"],
        author_id=async_test_user2.id,
        content=f"@{async_test_user.username} 你看下这个",
    )

    types = sorted(row.type for row in await _notifications_for(async_db, async_test_user.id))
    assert types == ["issue_comment", "mention"]


@pytest.mark.asyncio
async def test_issue_assign_notifies_assignee(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    from app.services.collaboration import issue_service

    issue = await issue_service.create_issue(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        title="Docs",
    )

    await issue_service.update_issue(
        async_db,
        repository_id=async_test_repo.id,
        issue_number=issue["issue_number"],
        user_id=async_test_user.id,
        assignee_id=async_test_user2.id,
    )

    rows = await _notifications_for(async_db, async_test_user2.id)
    assert [row.type for row in rows] == ["issue_assigned"]


@pytest.mark.asyncio
async def test_create_pull_request_notifies_watchers(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    from app.services.collaboration import pull_request_service

    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    pr = await pull_request_service.create_pull_request(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        title="Add search",
        description=None,
        source_branch="feature/search",
        target_branch="main",
    )

    rows = await _notifications_for(async_db, async_test_user2.id)
    assert [row.type for row in rows] == ["pull_request_opened"]
    assert rows[0].target_type == "pull_request"
    assert str(rows[0].target_id) == str(pr["id"])


@pytest.mark.asyncio
async def test_create_pr_comment_notifies_author(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    from app.services.collaboration import pull_request_service

    pr = await pull_request_service.create_pull_request(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        title="Refactor",
        description=None,
        source_branch="feature/refactor",
        target_branch="main",
    )

    await pull_request_service.create_pr_comment(
        async_db,
        repository_id=async_test_repo.id,
        pr_number=pr["pr_number"],
        author_id=async_test_user2.id,
        content="LGTM",
    )

    rows = await _notifications_for(async_db, async_test_user.id)
    assert [row.type for row in rows] == ["pr_comment"]


@pytest.mark.asyncio
async def test_release_published_notifies_watchers(async_db: AsyncSession, async_test_user, async_test_user2, async_test_repo):
    from app.services.collaboration import release_service

    await _add_watcher(async_db, async_test_repo.id, async_test_user2.id)

    await release_service.create_release(
        async_db,
        repository_id=async_test_repo.id,
        author_id=async_test_user.id,
        tag_name="v0.1.0",
        name="First",
        commit_hash="0" * 40,
        create_git_tag=False,
    )

    rows = await _notifications_for(async_db, async_test_user2.id)
    assert [row.type for row in rows] == ["release_published"]
