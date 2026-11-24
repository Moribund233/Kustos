import logging
from datetime import datetime, timezone
from typing import Optional
import uuid
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from app.models.notification import Notification
from app.models.issue import Issue
from app.models.pull_request import PullRequest
from app.models.user import User
from app.core.exception import NotFoundException
from app.utils.email_utils import send_notification_email
from app.services.messaging import notification_preference_service
from app.services.realtime.notification_push import notify_user

logger = logging.getLogger(__name__)


def build_notification_response(notif: Notification) -> dict:
    return {
        "id": notif.id,
        "type": notif.type,
        "title": notif.title,
        "message": notif.message,
        "repository_id": notif.repository_id,
        "target_type": notif.target_type,
        "target_id": notif.target_id,
        "is_read": notif.is_read,
        "created_at": notif.created_at.isoformat() if notif.created_at else None,
        "read_at": notif.read_at.isoformat() if notif.read_at else None,
    }


async def _enrich_navigation(db: AsyncSession, payload: dict) -> dict:
    """补上「点开该跳哪」所需的两样东西。

    路由要的是 ``/owner/repo/pull-requests?pr=<编号>``，而通知表里存的是
    ``repository_id`` + ``target_id``（两个 UUID）。让前端拿 UUID 反查要有额外
    请求、还要处理权限与 404；在服务端补 ``repository_path`` 与
    ``target_number`` 两个字段，点击就能直接拼出地址。

    查询失败不影响通知本身：这两个字段缺了，前端只是不可跳转。
    """
    repository_id = payload.get("repository_id")
    if not repository_id:
        return payload
    try:
        from app.models.repository import Repository

        repo = await db.get(Repository, repository_id)
        if repo is not None:
            payload["repository_path"] = repo.path

        target_type = payload.get("target_type")
        target_id = payload.get("target_id")
        if target_id and target_type == "pull_request":
            stmt = select(PullRequest.pr_number).filter(PullRequest.id == target_id)
            number = (await db.execute(stmt)).scalar_one_or_none()
            if number is not None:
                payload["target_number"] = number
        elif target_id and target_type == "issue":
            stmt = select(Issue.issue_number).filter(Issue.id == target_id)
            number = (await db.execute(stmt)).scalar_one_or_none()
            if number is not None:
                payload["target_number"] = number
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to enrich notification navigation fields: %s", exc)
    return payload


async def create_notification(
    db: AsyncSession,
    user_id: uuid.UUID,
    type: str,
    title: str,
    message: str,
    repository_id: Optional[uuid.UUID] = None,
    target_type: Optional[str] = None,
    target_id: Optional[uuid.UUID] = None,
    send_email: bool = False,
) -> dict:
    """写一条站内通知并推送。

    这里是「给一个用户写一条」的原子操作，**不做**站内偏好判断——是否该写给
    某人由调用方决定（事件层 ``notification_events._dispatch`` 会查偏好）；
    底层函数静默不写会让 ``POST /notifications`` 这类直接调用返回空结果。
    邮件偏好在这里判断，因为发信是被显式请求的副作用。
    """
    notif = Notification(
        user_id=user_id,
        type=type,
        title=title,
        message=message,
        repository_id=repository_id,
        target_type=target_type,
        target_id=target_id,
    )
    db.add(notif)
    await db.flush()
    await db.refresh(notif)

    if send_email:
        should_send = await notification_preference_service.should_send_email(
            db, user_id, type
        )
        if should_send:
            stmt = select(User).where(User.id == user_id)
            result = await db.execute(stmt)
            user = result.scalar_one_or_none()
            if user and user.email:
                success = await send_notification_email(
                    to_email=user.email,
                    subject=title,
                    title=title,
                    message=message,
                )
                if not success:
                    logger.warning("Failed to send notification email to %s for notification type '%s'", user.email, type)

    result_data = await _enrich_navigation(db, build_notification_response(notif))
    try:
        # 推送时随带最新未读数, 客户端免回查
        unread_count = await get_unread_count(db, user_id)
        await notify_user(user_id, type, result_data, unread_count=unread_count)
    except Exception as e:
        logger.warning("Failed to push WebSocket notification for user %d: %s", user_id, e)

    return result_data


async def get_user_notifications(
    db: AsyncSession,
    user_id: uuid.UUID,
    unread_only: bool = False,
    skip: int = 0,
    limit: int = 20,
) -> dict:
    stmt = select(Notification).where(Notification.user_id == user_id)
    if unread_only:
        stmt = stmt.where(Notification.is_read == False)
    stmt = stmt.order_by(Notification.created_at.desc())

    count_stmt = select(func.count(Notification.id)).where(Notification.user_id == user_id)
    if unread_only:
        count_stmt = count_stmt.where(Notification.is_read == False)

    result = await db.execute(stmt.offset(skip).limit(limit))
    notifications = result.scalars().all()

    total_result = await db.execute(count_stmt)
    total = total_result.scalar()

    return {
        "notifications": [build_notification_response(n) for n in notifications],
        "total": total,
    }


async def get_unread_count(db: AsyncSession, user_id: uuid.UUID) -> int:
    stmt = select(func.count(Notification.id)).where(
        Notification.user_id == user_id,
        Notification.is_read == False,
    )
    result = await db.execute(stmt)
    return int(result.scalar() or 0)


async def mark_as_read(db: AsyncSession, notification_id: uuid.UUID, user_id: uuid.UUID) -> dict:
    stmt = select(Notification).where(
        Notification.id == notification_id,
        Notification.user_id == user_id,
    )
    result = await db.execute(stmt)
    notif = result.scalar_one_or_none()
    if not notif:
        raise NotFoundException(detail="Notification not found", error_code="notification_not_found")

    notif.is_read = True
    notif.read_at = datetime.now(timezone.utc)
    await db.flush()
    await db.refresh(notif)
    return build_notification_response(notif)


async def mark_all_as_read(db: AsyncSession, user_id: uuid.UUID) -> int:
    stmt = select(Notification).where(
        Notification.user_id == user_id,
        Notification.is_read == False,
    )
    result = await db.execute(stmt)
    notifications = result.scalars().all()

    for notif in notifications:
        notif.is_read = True
        notif.read_at = datetime.now(timezone.utc)

    await db.flush()
    return len(notifications)


async def delete_notification(db: AsyncSession, notification_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    stmt = select(Notification).where(
        Notification.id == notification_id,
        Notification.user_id == user_id,
    )
    result = await db.execute(stmt)
    notif = result.scalar_one_or_none()
    if not notif:
        raise NotFoundException(detail="Notification not found", error_code="notification_not_found")

    await db.delete(notif)
    await db.flush()
    return True
