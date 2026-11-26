"""
邮件通知工具。

提供异步发信与 HTML 模板渲染；SMTP 参数统一从 [smtp] 配置节读取，
未配置服务器时直接放弃发送。
"""
import logging
from typing import Optional
from email.message import EmailMessage

import aiosmtplib
from jinja2 import Template

from app.core.config import get_config_value

logger = logging.getLogger(__name__)

# HTML template for notification emails
EMAIL_TEMPLATE = """
<html>
<head>
    <style>
        body { font-family: Arial, sans-serif; margin: 0; padding: 20px; background-color: #f5f5f5; }
        .container { max-width: 600px; margin: 0 auto; background-color: white; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
        .header { background-color: #007bff; color: white; padding: 20px; text-align: center; }
        .content { padding: 30px; }
        .message { margin-bottom: 20px; line-height: 1.6; color: #333; }
        .action-btn { display: inline-block; background-color: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; font-weight: bold; }
        .footer { padding: 20px; text-align: center; font-size: 12px; color: #666; border-top: 1px solid #eee; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>{{ title }}</h1>
        </div>
        <div class="content">
            <div class="message">{{ message }}</div>
            {% if action_url %}
            <p>
                <a href="{{ action_url }}" class="action-btn">
                    {{ action_label or 'View Details' }}
                </a>
            </p>
            {% endif %}
        </div>
        <div class="footer">
            <p>This is an automated notification from Kustos.</p>
        </div>
    </div>
</body>
</html>
"""


def get_email_status() -> dict:
    """供管理台「能力」页展示的邮件配置状态；不含任何凭据明文。"""
    host = get_config_value("smtp", "host", "")
    username = get_config_value("smtp", "username", "")
    password = get_config_value("smtp", "password", "")
    return {
        "configured": bool(host),
        "host": host,
        "port": get_config_value("smtp", "port", 587),
        "from_email": get_config_value("smtp", "from_email", "noreply@kustos.local"),
        "use_tls": bool(get_config_value("smtp", "use_tls", False)),
        "start_tls": bool(get_config_value("smtp", "start_tls", True)),
        "token_ttl_seconds": get_config_value("smtp", "token_ttl_seconds", 3600),
        "username_configured": bool(username),
        "credentials_configured": bool(username and password),
    }


def build_notification_html(
    title: str,
    message: str,
    action_url: Optional[str] = None,
    action_label: Optional[str] = None,
) -> str:
    """
    渲染通知邮件 HTML。

    Args:
        title: 邮件标题
        message: 通知正文
        action_url: 可选的操作链接
        action_label: 操作链接文案（默认 View Details）

    Returns:
        str: 渲染后的 HTML；用户输入一律转义，不原样拼进模板
    """
    # 标题/正文含用户可控内容（PR 标题、用户名、评论摘要），必须自动转义
    template = Template(EMAIL_TEMPLATE, autoescape=True)
    return template.render(
        title=title,
        message=message,
        action_url=action_url,
        action_label=action_label,
    )


async def send_notification_email(
    to_email: str,
    subject: str,
    title: str,
    message: str,
    action_url: Optional[str] = None,
    action_label: Optional[str] = None,
) -> bool:
    """
    异步发送通知邮件。

    Args:
        to_email: 收件人地址
        subject: 邮件主题
        title: 模板标题
        message: 通知正文
        action_url: 可选的操作链接
        action_label: 操作链接文案

    Returns:
        bool: 成功返回 True；未配置 SMTP 或发送失败返回 False
    """
    try:
        smtp_host = get_config_value("smtp", "host", "")
        if not smtp_host:
            logger.debug("SMTP 未配置，跳过邮件发送")
            return False
        smtp_port = get_config_value("smtp", "port", 587)
        smtp_username = get_config_value("smtp", "username", "")
        smtp_password = get_config_value("smtp", "password", "")
        smtp_use_tls = get_config_value("smtp", "use_tls", False)
        smtp_start_tls = get_config_value("smtp", "start_tls", True)
        from_email = get_config_value("smtp", "from_email", "noreply@kustos.local")
        timeout = get_config_value("smtp", "timeout_seconds", 10.0)

        html_content = build_notification_html(
            title=title,
            message=message,
            action_url=action_url,
            action_label=action_label,
        )

        msg = EmailMessage()
        msg["From"] = from_email
        msg["To"] = to_email
        msg["Subject"] = subject
        msg.set_content(html_content, subtype="html")

        await aiosmtplib.send(
            msg,
            hostname=smtp_host,
            port=smtp_port,
            username=smtp_username or None,
            password=smtp_password or None,
            use_tls=smtp_use_tls,
            start_tls=smtp_start_tls,
            timeout=timeout,
        )

        logger.info("通知邮件已发送至 %s", to_email)
        return True

    except Exception as e:
        logger.error("发送通知邮件至 %s 失败: %s", to_email, str(e))
        return False
