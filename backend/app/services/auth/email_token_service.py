"""邮箱令牌服务：注册验证与自助找回密码共用的一次性令牌。"""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config_value
from app.core.exception import ValidationException
from app.models import EmailToken, User
from app.models.user_device import UserDevice
from app.services.auth.token_service import revoke_family
from app.services.auth.user_service import get_password_hash
from app.utils.email_utils import send_notification_email

PURPOSE_VERIFY = "verify"
PURPOSE_RESET = "reset"

#: 两种请求的返回完全一致，避免借响应差异枚举已注册邮箱
_GENERIC_MESSAGE = {"message": "If the email is registered, an email has been sent."}


def _hash_token(token: str) -> str:
    """令牌入库前单向哈希，拖库无法直接用于重置。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def _find_user_by_email(db: AsyncSession, email: str) -> Optional[User]:
    result = await db.execute(select(User).where(User.email == email))
    return result.scalar_one_or_none()


async def issue_token(
    db: AsyncSession, user: User, purpose: str, ttl_seconds: Optional[int] = None
) -> str:
    """
    签发一次性验证码；同用户同用途的未使用验证码立即失效。

    Args:
        db: 数据库会话
        user: 目标用户
        purpose: ``verify`` 或 ``reset``
        ttl_seconds: 有效期（秒）

    Returns:
        str: 明文验证码，仅此一次返回，写入邮件正文
    """
    now = datetime.now(timezone.utc)
    ttl = (
        ttl_seconds
        if ttl_seconds is not None
        else get_config_value("smtp", "token_ttl_seconds", 3600)
    )
    old = await db.execute(
        select(EmailToken).where(
            EmailToken.user_id == user.id,
            EmailToken.purpose == purpose,
            EmailToken.used_at.is_(None),
        ).with_for_update()
    )
    for row in old.scalars().all():
        row.used_at = now

    # 验证码由用户在实例页面输入
    code = secrets.token_urlsafe(6)
    db.add(
        EmailToken(
            user_id=user.id,
            purpose=purpose,
            token_hash=_hash_token(code),
            expires_at=now + timedelta(seconds=ttl),
        )
    )
    await db.flush()
    return code


async def consume_token(db: AsyncSession, token: str, purpose: str) -> User:
    """
    校验并消费令牌。

    Args:
        db: 数据库会话
        token: 用户输入的验证码
        purpose: ``verify`` 或 ``reset``

    Returns:
        User: 验证码所属用户

    Raises:
        ValidationException: 验证码不存在、过期、已使用或用途不符
    """
    now = datetime.now(timezone.utc)
    code = (token or "").strip()
    if not code:
        raise ValidationException(detail="验证码无效", error_code="email_token_invalid")

    row = (
        await db.execute(
            select(EmailToken).where(
                EmailToken.token_hash == _hash_token(code),
                EmailToken.purpose == purpose,
                EmailToken.used_at.is_(None),
                EmailToken.expires_at > now,
            ).with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise ValidationException(detail="验证码无效或已过期", error_code="email_token_invalid")

    row.used_at = now
    # 立刻落库：同一会话内再次消费也必须被 used_at 过滤掉
    await db.flush()
    user = await db.get(User, row.user_id)
    if user is None:
        raise ValidationException(detail="验证码无效或已过期", error_code="email_token_invalid")
    return user


async def _send_code(db: AsyncSession, user: User, purpose: str, code: str) -> bool:
    """按用途发送验证码；不含任何需要对外可达的站点地址。"""
    subject = "重置你的 Kustos 密码" if purpose == PURPOSE_RESET else "验证你的 Kustos 邮箱"
    page = "/reset-password" if purpose == PURPOSE_RESET else "/verify-email"
    message = (
        f"验证码：{code}。请在 Kustos 实例的 {page} 页面输入后设置新密码；"
        "一小时内有效且只能使用一次。"
        if purpose == PURPOSE_RESET
        else f"验证码：{code}。请在 Kustos 实例的 {page} 页面输入后完成验证；"
        "一小时内有效且只能使用一次。"
    )
    return await send_notification_email(
        to_email=user.email,
        subject=subject,
        title=subject,
        message=message,
    )


async def request_password_reset(db: AsyncSession, email: str) -> dict:
    """申请重置密码：邮箱存在才发信，响应恒定，不泄露注册状态。"""
    user = await _find_user_by_email(db, email)
    if user is not None and user.is_active:
        token = await issue_token(db, user, PURPOSE_RESET)
        await _send_code(db, user, PURPOSE_RESET, token)
    return dict(_GENERIC_MESSAGE)


async def request_verification(db: AsyncSession, email: str) -> dict:
    """注册后发送验证邮件；无对应用户时静默跳过。

    开启「邮箱验证前置」时账号初始为 is_active=False，此处仍须发码，
    用户才能自助验证并激活，否则注册会被永久锁死。
    """
    user = await _find_user_by_email(db, email)
    if user is not None:
        token = await issue_token(db, user, PURPOSE_VERIFY)
        await _send_code(db, user, PURPOSE_VERIFY, token)
    return dict(_GENERIC_MESSAGE)


async def reset_password(db: AsyncSession, token: str, new_password: str) -> dict:
    """用一次性令牌设置新密码。"""
    if not new_password or len(new_password) < 6:
        raise ValidationException(
            detail="新密码至少 6 位", error_code="user_password_too_short"
        )
    user = await consume_token(db, token, PURPOSE_RESET)
    user.password = get_password_hash(new_password)

    # 改密即视为凭据已泄露：撤销该用户所有登录设备的 refresh 家族，
    # 让此前签发的 access/refresh 立即失效（不只是当前请求会话）。
    devices = (
        await db.execute(select(UserDevice).filter(UserDevice.user_id == user.id))
    ).scalars().all()
    for device in devices:
        if device.revoked_at is None:
            await revoke_family(db, device.family_id, revoked_by=user.id)
            device.revoked_at = datetime.now(timezone.utc)

    await db.flush()
    return {"message": "Password reset successfully"}


async def verify_email(db: AsyncSession, token: str) -> User:
    """消费验证令牌并返回其所属用户，供「邮箱验证前置」流程激活账号。"""
    return await consume_token(db, token, PURPOSE_VERIFY)
