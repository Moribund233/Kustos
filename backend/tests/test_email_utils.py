import pytest
from unittest.mock import AsyncMock, patch
from app.utils.email_utils import send_notification_email, build_notification_html


def _smtp_config(**overrides):
    """邮件配置的测试替身：get_config_value(section, key, default) 的副作用。"""
    values = {
        "host": "smtp.example.com",
        "port": 587,
        "username": "user",
        "password": "secret",
        "use_tls": True,
        "start_tls": False,
        "from_email": "noreply@example.com",
        "timeout_seconds": 10.0,
    }
    values.update(overrides)
    return lambda section, key, default: values.get(key, default)


def test_build_notification_html():
    html = build_notification_html(
        title="New Mention",
        message="@user mentioned you in PR #12",
        action_url="https://example.com/pr/12",
        action_label="View PR",
    )
    assert "New Mention" in html
    assert "@user mentioned you in PR #12" in html
    assert "https://example.com/pr/12" in html
    assert "View PR" in html
    assert "<html" in html


def test_build_notification_html_escapes_user_content():
    """标题/正文来自 PR 标题、用户名、评论摘要，不能原样拼进邮件 HTML。"""
    html = build_notification_html(
        title="<script>alert(1)</script>",
        message='<a href="http://evil">click</a>',
    )
    assert "<script>" not in html
    assert "&lt;script&gt;" in html
    assert "<a href=" not in html
    assert "click&lt;/a&gt;" in html


@pytest.mark.asyncio
async def test_send_notification_email_success():
    with patch(
        "app.utils.email_utils.get_config_value", side_effect=_smtp_config()
    ), patch(
        "app.utils.email_utils.aiosmtplib.send", new_callable=AsyncMock
    ) as mock_send:
        mock_send.return_value = None
        result = await send_notification_email(
            to_email="user@example.com",
            subject="Test Subject",
            title="Test Title",
            message="Test message",
            action_url="https://example.com",
        )
        assert result is True
        mock_send.assert_called_once()


@pytest.mark.asyncio
async def test_send_notification_email_failure():
    with patch(
        "app.utils.email_utils.get_config_value", side_effect=_smtp_config()
    ), patch(
        "app.utils.email_utils.aiosmtplib.send", new_callable=AsyncMock
    ) as mock_send:
        mock_send.side_effect = Exception("SMTP connection failed")
        result = await send_notification_email(
            to_email="user@example.com",
            subject="Test",
            title="Test",
            message="Test",
        )
        assert result is False


@pytest.mark.asyncio
async def test_send_notification_email_skips_when_smtp_not_configured():
    """未配置 SMTP 时直接放弃，不去连默认 localhost:587。"""
    with patch(
        "app.utils.email_utils.get_config_value", side_effect=_smtp_config(host="")
    ), patch(
        "app.utils.email_utils.aiosmtplib.send", new_callable=AsyncMock
    ) as mock_send:
        result = await send_notification_email(
            to_email="user@example.com",
            subject="Test",
            title="Test",
            message="Test",
        )
        assert result is False
        mock_send.assert_not_called()


@pytest.mark.asyncio
async def test_send_notification_email_uses_configured_smtp_and_timeout():
    """SMTP 参数来自配置节，且带超时，避免发信挂住调用方请求。"""
    config = _smtp_config(
        host="mail.internal",
        port=2525,
        username="sender",
        password="authorization-code",
        use_tls=False,
        start_tls=True,
        from_email="alerts@example.com",
        timeout_seconds=3.5,
    )
    with patch("app.utils.email_utils.get_config_value", side_effect=config), patch(
        "app.utils.email_utils.aiosmtplib.send", new_callable=AsyncMock
    ) as mock_send:
        result = await send_notification_email(
            to_email="user@example.com",
            subject="Test Subject",
            title="Test Title",
            message="Test message",
        )
        assert result is True
        message = mock_send.call_args.args[0]
        assert message["From"] == "alerts@example.com"
        assert message["To"] == "user@example.com"
        assert mock_send.call_args.kwargs == {
            "hostname": "mail.internal",
            "port": 2525,
            "username": "sender",
            "password": "authorization-code",
            "use_tls": False,
            "start_tls": True,
            "timeout": 3.5,
        }


def test_build_notification_html_no_action():
    html = build_notification_html(
        title="System Notice",
        message="Maintenance scheduled",
    )
    assert "System Notice" in html
    assert "Maintenance scheduled" in html
