"""邮箱令牌模型：注册验证与自助找回密码共用的一次性令牌。"""
from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy import Uuid as SAUuid
from sqlalchemy.orm import mapped_column

from app.models.base import TimestampMixin


class EmailToken(TimestampMixin):
    """一次性邮件验证码；只存 SHA256 哈希，明文只在邮件正文里出现一次。"""
    __tablename__ = "email_tokens"

    user_id = mapped_column(
        SAUuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False, index=True,
    )
    token_hash = mapped_column(String(64), nullable=False, unique=True, index=True)
    purpose = mapped_column(String(16), nullable=False, comment="verify / reset")
    expires_at = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    used_at = mapped_column(DateTime(timezone=True), nullable=True)
