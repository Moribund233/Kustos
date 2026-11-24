from typing import Dict, Any
import uuid
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.models.notification_preference import NotificationPreference


def build_pref_response(pref: NotificationPreference) -> dict:
    return {
        "id": pref.id,
        "user_id": pref.user_id,
        "email_on_mention": pref.email_on_mention,
        "email_on_pr_review": pref.email_on_pr_review,
        "email_on_issue_comment": pref.email_on_issue_comment,
        "email_on_pr_merge": pref.email_on_pr_merge,
        "email_on_release": pref.email_on_release,
        "in_app_on_mention": pref.in_app_on_mention,
        "in_app_on_pr_review": pref.in_app_on_pr_review,
        "in_app_on_issue_comment": pref.in_app_on_issue_comment,
        "created_at": pref.created_at.isoformat() if pref.created_at else None,
        "updated_at": pref.updated_at.isoformat() if pref.updated_at else None,
    }


async def get_or_create(db: AsyncSession, user_id: uuid.UUID) -> dict:
    stmt = select(NotificationPreference).where(NotificationPreference.user_id == user_id)
    result = await db.execute(stmt)
    pref = result.scalar_one_or_none()
    if pref:
        return build_pref_response(pref)

    pref = NotificationPreference(user_id=user_id)
    db.add(pref)
    await db.flush()
    await db.refresh(pref)
    return build_pref_response(pref)


async def update_preferences(db: AsyncSession, user_id: uuid.UUID, **kwargs) -> dict:
    stmt = select(NotificationPreference).where(NotificationPreference.user_id == user_id)
    result = await db.execute(stmt)
    pref = result.scalar_one_or_none()
    if not pref:
        pref = NotificationPreference(user_id=user_id)
        db.add(pref)

    allowed_fields = {
        "email_on_mention", "email_on_pr_review", "email_on_issue_comment",
        "email_on_pr_merge", "email_on_release",
        "in_app_on_mention", "in_app_on_pr_review", "in_app_on_issue_comment",
    }
    for key, value in kwargs.items():
        if key in allowed_fields:
            setattr(pref, key, value)

    await db.flush()
    await db.refresh(pref)
    return build_pref_response(pref)


# 事件类型 → 偏好键。
#
# 两套名字必须分开：``Notification.type`` 是具体事件（一条通知只描述一件事），
# 偏好表只有五个粗粒度开关。映射放这里而不是散在调用点，是为了让「新增一种
# 事件」只有一个地方需要决定它归哪个开关、或者不受任何开关约束。
#
# 不在表里的事件（如 ``pull_request_opened``）不受偏好约束，一律投递：
# 偏好表里没有对应开关时，静默丢弃用户可能想看的通知是更坏的默认。
EVENT_PREFERENCE_KEY: Dict[str, str] = {
    "mention": "mention",
    "review_requested": "pr_review",
    "pr_review_submitted": "pr_review",
    "pr_comment": "issue_comment",
    "issue_comment": "issue_comment",
    "pr_merged": "pr_merge",
    "release_published": "release",
}


async def should_send_email(db: AsyncSession, user_id: uuid.UUID, event_type: str) -> bool:
    """是否给该事件发邮件。

    参数是**事件类型**（``review_requested`` 这类），内部先折算成偏好键；
    表里没有的事件默认发送，由调用方用「SMTP 是否配置」再收一道。
    """
    key = EVENT_PREFERENCE_KEY.get(event_type, event_type)
    prefs = await get_or_create(db, user_id)
    mapping = {
        "mention": prefs["email_on_mention"],
        "pr_review": prefs["email_on_pr_review"],
        "issue_comment": prefs["email_on_issue_comment"],
        "pr_merge": prefs["email_on_pr_merge"],
        "release": prefs["email_on_release"],
    }
    return mapping.get(key, True)


async def should_send_in_app(db: AsyncSession, user_id: uuid.UUID, event_type: str) -> bool:
    """是否给该事件写站内通知。

    注意偏好表只有三个站内开关，``in_app_on_*`` 覆盖不到的事件（合并、发版）
    走默认值 True——它们本来就是低频、用户明确订阅了仓库才收得到。
    """
    key = EVENT_PREFERENCE_KEY.get(event_type, event_type)
    prefs = await get_or_create(db, user_id)
    mapping = {
        "mention": prefs["in_app_on_mention"],
        "pr_review": prefs["in_app_on_pr_review"],
        "issue_comment": prefs["in_app_on_issue_comment"],
    }
    return mapping.get(key, True)
