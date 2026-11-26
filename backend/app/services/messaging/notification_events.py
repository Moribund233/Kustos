"""业务事件的站内通知投递

``notification_service.create_notification`` 负责「给一个用户写一条」，
本模块负责「一个业务事件该通知谁」。分开的理由：前者是所有事件的公共漏斗，
后者按事件类型各写一段——统一在一处，事件点就只剩一行调用。

**所有函数都不抛异常**：通知失败绝不能回滚主业务（开 PR 失败于「通知没发出去」
是本末倒置）。失败只记日志，调用方不需要包 try/except。

邮件默认关闭：站内通知实时可见，邮件是额外的打扰，且需要实例配好 SMTP。
需要邮件的场合显式传 ``send_email=True``。
"""
import logging
import uuid
from typing import Iterable, Optional

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.messaging import notification_preference_service, notification_recipients
from app.services.messaging.notification_service import create_notification

logger = logging.getLogger(__name__)


async def _dispatch(
    db: AsyncSession,
    recipients: Iterable[Optional[uuid.UUID]],
    *,
    type: str,
    title: str,
    message: str,
    repository_id: Optional[uuid.UUID] = None,
    target_type: Optional[str] = None,
    target_id: Optional[uuid.UUID] = None,
    actor_id: Optional[uuid.UUID] = None,
    send_email: bool = False,
) -> int:
    """给一批收件人各写一条通知；返回成功条数。

    去重、剔除发起者与 ``None`` 都在这里做，调用方不必自己过滤——重复的人
    （比如既是 issue 作者又是被 @ 的人）只该收到一条。
    """
    people = {uid for uid in recipients if uid is not None}
    if actor_id is not None:
        people.discard(actor_id)

    delivered = 0
    for user_id in people:
        try:
            # 站内开关关掉就整条不写：否则用户关了开关，铃铛照样亮
            if not await notification_preference_service.should_send_in_app(
                db, user_id, type
            ):
                continue
            await create_notification(
                db=db,
                user_id=user_id,
                type=type,
                title=title,
                message=message,
                repository_id=repository_id,
                target_type=target_type,
                target_id=target_id,
                send_email=send_email,
            )
            delivered += 1
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Failed to notify user %s for event %s: %s", user_id, type, exc
            )
    return delivered


async def notify_pull_request_opened(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    pr_id: uuid.UUID,
    pr_number: int,
    title: str,
    actor_id: uuid.UUID,
    actor_username: str,
) -> int:
    """开 PR：通知仓库关注者（旁观型事件，不挨个打扰全体成员）。"""
    recipients = await notification_recipients.resolve_recipients(
        db, repository_id, include_watchers=True, exclude_user_id=actor_id
    )
    return await _dispatch(
        db,
        recipients,
        type="pull_request_opened",
        title=f"New pull request #{pr_number}",
        message=f"{actor_username} opened: {title}",
        repository_id=repository_id,
        target_type="pull_request",
        target_id=pr_id,
        actor_id=actor_id,
    )


async def notify_pr_review_submitted(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    pr_id: uuid.UUID,
    pr_number: int,
    pr_title: str,
    author_id: uuid.UUID,
    reviewer_id: uuid.UUID,
    reviewer_username: str,
    state: str,
) -> int:
    """评审结论：只通知 PR 作者。"""
    verdict = "approved" if state == "approved" else "requested changes on"
    return await _dispatch(
        db,
        [author_id],
        type="pr_review_submitted",
        title=f"Review on #{pr_number}: {state.replace('_', ' ')}",
        message=f"{reviewer_username} {verdict} {pr_title}",
        repository_id=repository_id,
        target_type="pull_request",
        target_id=pr_id,
        actor_id=reviewer_id,
        send_email=True,
    )


async def notify_pr_merged(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    pr_id: uuid.UUID,
    pr_number: int,
    pr_title: str,
    author_id: Optional[uuid.UUID],
    merger_id: uuid.UUID,
    merger_username: str,
) -> int:
    """合并：作者 + 仓库关注者。"""
    recipients = await notification_recipients.resolve_recipients(
        db,
        repository_id,
        explicit=[author_id] if author_id else [],
        include_watchers=True,
        exclude_user_id=merger_id,
    )
    return await _dispatch(
        db,
        recipients,
        type="pr_merged",
        title=f"Merged #{pr_number}",
        message=f"{merger_username} merged {pr_title}",
        repository_id=repository_id,
        target_type="pull_request",
        target_id=pr_id,
        actor_id=merger_id,
        send_email=True,
    )


async def notify_pr_comment(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    pr_id: uuid.UUID,
    pr_number: int,
    pr_title: str,
    author_id: uuid.UUID,
    commenter_id: uuid.UUID,
    commenter_username: str,
    content: str,
    parent_author_id: Optional[uuid.UUID] = None,
) -> int:
    """PR 评论：PR 作者 + 父评论作者 + 正文里 @ 到的人。"""
    mentioned = await notification_recipients.parse_mentions(
        db, content, repository_id=repository_id
    )
    recipients = await notification_recipients.resolve_recipients(
        db,
        repository_id,
        explicit=[author_id, parent_author_id, *mentioned],
        exclude_user_id=commenter_id,
    )
    return await _dispatch(
        db,
        recipients,
        type="pr_comment",
        title=f"New comment on #{pr_number}",
        message=f"{commenter_username} commented on {pr_title}",
        repository_id=repository_id,
        target_type="pull_request",
        target_id=pr_id,
        actor_id=commenter_id,
        send_email=True,
    )


async def notify_mentions(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    content: str,
    actor_id: uuid.UUID,
    actor_username: str,
    target_type: str,
    target_id: uuid.UUID,
    label: str,
) -> int:
    """单独把「@提及」当一种通知发出去。

    被 @ 的人既会收到事件型通知（``pr_comment``/``issue_comment``），也会收到这一条；
    两者的差别在语义：前者是「你看的这东西有新评论」，后者是「有人在找你」。
    偏好表里也确实是两个开关，不能合并。
    """
    mentioned = await notification_recipients.parse_mentions(
        db, content, repository_id=repository_id
    )
    if not mentioned:
        return 0
    return await _dispatch(
        db,
        mentioned,
        type="mention",
        title=f"{actor_username} mentioned you",
        message=f"In {label}: {_excerpt(content)}",
        repository_id=repository_id,
        target_type=target_type,
        target_id=target_id,
        actor_id=actor_id,
        send_email=True,
    )


async def notify_issue_opened(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    issue_id: uuid.UUID,
    issue_number: int,
    title: str,
    actor_id: uuid.UUID,
    actor_username: str,
    assignee_id: Optional[uuid.UUID] = None,
) -> int:
    """开 Issue：关注者 + 指派人。"""
    recipients = await notification_recipients.resolve_recipients(
        db,
        repository_id,
        explicit=[assignee_id] if assignee_id else [],
        include_watchers=True,
        exclude_user_id=actor_id,
    )
    return await _dispatch(
        db,
        recipients,
        type="issue_opened",
        title=f"New issue #{issue_number}",
        message=f"{actor_username} opened: {title}",
        repository_id=repository_id,
        target_type="issue",
        target_id=issue_id,
        actor_id=actor_id,
    )


async def notify_issue_assigned(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    issue_id: uuid.UUID,
    issue_number: int,
    title: str,
    assignee_id: uuid.UUID,
    actor_id: uuid.UUID,
    actor_username: str,
) -> int:
    """指派 Issue：只通知被指派人。"""
    return await _dispatch(
        db,
        [assignee_id],
        type="issue_assigned",
        title=f"Assigned to you: #{issue_number}",
        message=f"{actor_username} assigned you {title}",
        repository_id=repository_id,
        target_type="issue",
        target_id=issue_id,
        actor_id=actor_id,
    )


async def notify_issue_comment(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    issue_id: uuid.UUID,
    issue_number: int,
    issue_title: str,
    author_id: uuid.UUID,
    assignee_id: Optional[uuid.UUID],
    commenter_id: uuid.UUID,
    commenter_username: str,
    content: str,
) -> int:
    """Issue 评论：作者 + 指派人 + 正文里 @ 到的人。"""
    mentioned = await notification_recipients.parse_mentions(
        db, content, repository_id=repository_id
    )
    recipients = await notification_recipients.resolve_recipients(
        db,
        repository_id,
        explicit=[author_id, assignee_id, *mentioned],
        exclude_user_id=commenter_id,
    )
    return await _dispatch(
        db,
        recipients,
        type="issue_comment",
        title=f"New comment on #{issue_number}",
        message=f"{commenter_username} commented on {issue_title}",
        repository_id=repository_id,
        target_type="issue",
        target_id=issue_id,
        actor_id=commenter_id,
        send_email=True,
    )


async def notify_release_published(
    db: AsyncSession,
    *,
    repository_id: uuid.UUID,
    release_id: uuid.UUID,
    tag_name: str,
    name: str,
    actor_id: uuid.UUID,
    actor_username: str,
) -> int:
    """发版：仓库关注者。"""
    recipients = await notification_recipients.resolve_recipients(
        db, repository_id, include_watchers=True, exclude_user_id=actor_id
    )
    return await _dispatch(
        db,
        recipients,
        type="release_published",
        title=f"Release {tag_name}",
        message=f"{actor_username} published {name or tag_name}",
        repository_id=repository_id,
        target_type="release",
        target_id=release_id,
        actor_id=actor_id,
        send_email=True,
    )


def _excerpt(text: str, limit: int = 140) -> str:
    """正文摘要：通知列表一行放得下，点开才是全文。"""
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"
