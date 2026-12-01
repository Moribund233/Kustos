"""邮件流程测试：注册邮箱验证与自助找回密码。"""
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exception import AuthenticationException, ValidationException
from app.main import create_app
from app.models import EmailToken, User
from app.models.user_device import UserDevice
from app.services.auth import email_token_service, token_service, user_service
from app.utils.password_utils import verify_password

client = TestClient(create_app())


async def _make_user(db: AsyncSession, **kwargs) -> User:
    """创建测试用户。"""
    defaults = dict(
        username=f"mail_{uuid.uuid4().hex[:8]}",
        email=f"mail_{uuid.uuid4().hex[:8]}@example.com",
        password="hashed_password_string",
        is_active=True,
    )
    defaults.update(kwargs)
    user = User(**defaults)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@pytest.mark.asyncio
async def test_issue_and_consume_token_once(async_db: AsyncSession):
    """令牌只存哈希、一次性消费；重复消费被拒。"""
    user = await _make_user(async_db)
    token = await email_token_service.issue_token(async_db, user, "verify")

    row = (
        await async_db.execute(select(EmailToken).where(EmailToken.user_id == user.id))
    ).scalar_one()
    assert row.token_hash != token

    consumed = await email_token_service.consume_token(async_db, token, "verify")
    assert consumed.id == user.id
    with pytest.raises(ValidationException):
        await email_token_service.consume_token(async_db, token, "verify")


@pytest.mark.asyncio
async def test_consume_normalizes_code_and_reports_code_errors(async_db: AsyncSession):
    """验证码容忍前后空格，错误文案按验证码表述。"""
    user = await _make_user(async_db)
    code = await email_token_service.issue_token(async_db, user, "verify")

    with pytest.raises(ValidationException) as exc:
        await email_token_service.consume_token(async_db, "   ", "verify")
    assert "验证码" in exc.value.detail
    assert "链接" not in exc.value.detail

    consumed = await email_token_service.consume_token(async_db, f"  {code}  ", "verify")
    assert consumed.id == user.id


@pytest.mark.asyncio
async def test_new_token_invalidates_previous(async_db: AsyncSession):
    """同一用途重复申请时旧令牌立即失效，避免多封邮件并存。"""
    user = await _make_user(async_db)
    old = await email_token_service.issue_token(async_db, user, "reset")
    new = await email_token_service.issue_token(async_db, user, "reset")

    with pytest.raises(ValidationException):
        await email_token_service.consume_token(async_db, old, "reset")
    assert (await email_token_service.consume_token(async_db, new, "reset")).id == user.id


@pytest.mark.asyncio
async def test_expired_token_rejected(async_db: AsyncSession):
    """过期令牌不可消费。"""
    user = await _make_user(async_db)
    token = await email_token_service.issue_token(async_db, user, "reset")
    row = (await async_db.execute(select(EmailToken))).scalar_one()
    row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    await async_db.flush()

    with pytest.raises(ValidationException):
        await email_token_service.consume_token(async_db, token, "reset")


@pytest.mark.asyncio
async def test_forgot_password_sends_link_and_hides_unknown_email(async_db: AsyncSession):
    """找回密码发链接；未知邮箱同样返回成功，不泄露账号是否存在。"""
    user = await _make_user(async_db)
    with patch(
        "app.services.auth.email_token_service.send_notification_email",
        new_callable=AsyncMock,
        return_value=True,
    ) as mock_send:
        message = await email_token_service.request_password_reset(async_db, user.email)
        assert "message" in message
        mock_send.assert_awaited_once()
        call = mock_send.await_args.kwargs
        assert call["to_email"] == user.email
        assert "验证码：" in call["message"]
        assert "/reset-password" in call["message"]
        assert "action_url" not in call

        mock_send.reset_mock()
        unknown = await email_token_service.request_password_reset(
            async_db, "nobody@example.com"
        )
        assert unknown == message
        mock_send.assert_not_awaited()


@pytest.mark.asyncio
async def test_registration_sends_verification_link(async_db: AsyncSession):
    """注册验证邮件带 verify 链接。"""
    user = await _make_user(async_db)
    with patch(
        "app.services.auth.email_token_service.send_notification_email",
        new_callable=AsyncMock,
        return_value=True,
    ) as mock_send:
        await email_token_service.request_verification(async_db, user.email)
        mock_send.assert_awaited_once()
        message = mock_send.await_args.kwargs["message"]
        assert "验证码：" in message
        assert "/verify-email" in message


@pytest.mark.asyncio
async def test_reset_password_updates_hash_and_consumes_token(async_db: AsyncSession):
    """重置成功后新密码可校验，令牌已消费。"""
    user = await _make_user(async_db)
    token = await email_token_service.issue_token(async_db, user, "reset")

    await email_token_service.reset_password(async_db, token, "brand-new-pass")
    await async_db.refresh(user)
    assert verify_password("brand-new-pass", user.password)

    with pytest.raises(ValidationException):
        await email_token_service.consume_token(async_db, token, "reset")


@pytest.mark.asyncio
async def test_reset_password_revokes_all_login_sessions(async_db: AsyncSession):
    """重置密码后，用户在改密前签发的所有 access/refresh 令牌立即失效。"""
    user = await _make_user(async_db)
    # 模拟两次登录：各签发一对令牌并登记设备（family_id 随 token 传递）
    pair_a = token_service.create_token_pair(
        user, extra_claims={"device_id": "dev-a", "device_name": "dev-a", "platform": "desktop"}
    )
    family_a = token_service.verify_token(pair_a["refresh_token"], "refresh").family_id
    async_db.add(UserDevice(
        user_id=user.id, device_id="dev-a", device_name="dev-a",
        platform="desktop", family_id=family_a,
    ))
    pair_b = token_service.create_token_pair(
        user, extra_claims={"device_id": "dev-b", "device_name": "dev-b", "platform": "desktop"}
    )
    family_b = token_service.verify_token(pair_b["refresh_token"], "refresh").family_id
    async_db.add(UserDevice(
        user_id=user.id, device_id="dev-b", device_name="dev-b",
        platform="desktop", family_id=family_b,
    ))
    await async_db.flush()

    token = await email_token_service.issue_token(async_db, user, "reset")
    await email_token_service.reset_password(async_db, token, "brand-new-pass")
    await async_db.commit()

    # 改密前签发的 access/refresh 全部被撤销
    for pair in (pair_a, pair_b):
        assert await token_service.verify_token_active(pair["access_token"], "access") is None
        with pytest.raises(AuthenticationException):
            await token_service.refresh_access_token(pair["refresh_token"], async_db)

    devices = (
        await async_db.execute(select(UserDevice).filter(UserDevice.user_id == user.id))
    ).scalars().all()
    assert all(d.revoked_at is not None for d in devices)


@pytest.mark.asyncio
async def test_verify_email_api(async_db: AsyncSession):
    """验证端点消费令牌并返回成功。"""
    user = await _make_user(async_db)
    token = await email_token_service.issue_token(async_db, user, "verify")
    await async_db.commit()  # API 走另一个会话，令牌必须先落库
    response = client.post("/api/v1/auth/verify-email", json={"token": token})
    assert response.status_code == 200, response.text
    assert response.json()["success"] is True


@pytest.mark.asyncio
async def test_email_change_sends_new_verification(async_db: AsyncSession):
    """改邮箱后向新地址发验证，旧地址令牌同时失效。"""
    user = await _make_user(async_db)
    old = await email_token_service.issue_token(async_db, user, "verify")
    with patch(
        "app.services.auth.email_token_service.send_notification_email",
        new_callable=AsyncMock,
        return_value=True,
    ) as mock_send:
        await user_service.update_user(
            user.id, {"email": "changed@example.com"}, async_db, user
        )
        mock_send.assert_awaited_once()
        assert mock_send.await_args.kwargs["to_email"] == "changed@example.com"

    with pytest.raises(ValidationException):
        await email_token_service.consume_token(async_db, old, "verify")


def test_email_status_hides_secret():
    """管理台状态只读展示配置形态，绝不回传密码。"""
    from app.utils.email_utils import get_email_status

    values = {
        "host": "mail.internal",
        "port": 2525,
        "username": "sender",
        "password": "authorization-code",
        "use_tls": False,
        "from_email": "alerts@example.com",
        "token_ttl_seconds": 600,
    }
    with patch(
        "app.utils.email_utils.get_config_value",
        side_effect=lambda section, key, default: values.get(key, default),
    ):
        status = get_email_status()
    assert status["configured"] is True
    assert status["host"] == "mail.internal"
    assert status["username_configured"] is True
    assert "password" not in status
    assert "authorization-code" not in str(status)


def test_email_status_api_admin_only(admin_headers):
    """能力页可读取邮件状态；未配置 SMTP 时 configured=false。"""
    response = client.get("/api/app/email/status", headers=admin_headers)
    assert response.status_code == 200, response.text
    assert response.json()["configured"] is False


@pytest.mark.asyncio
async def test_forgot_password_api_is_generic(async_db: AsyncSession):
    """忘记密码端点对存在/不存在的邮箱返回同一状态。"""
    user = await _make_user(async_db)
    with patch(
        "app.services.auth.email_token_service.send_notification_email",
        new_callable=AsyncMock,
        return_value=True,
    ):
        known = client.post("/api/v1/auth/forgot-password", json={"email": user.email})
        unknown = client.post(
            "/api/v1/auth/forgot-password", json={"email": "nobody@example.com"}
        )
    assert known.status_code == unknown.status_code == 202
    assert known.json() == unknown.json()
