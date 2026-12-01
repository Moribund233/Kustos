"""通用审计日志模型"""
from sqlalchemy import Integer, String, Text, ForeignKey, Index, Uuid as SAUuid
from sqlalchemy.orm import relationship, mapped_column
from app.models.base import TimestampMixin


class Activity(TimestampMixin):
    """
    通用审计日志

    记录仓库、Issue、PR、Release 等所有实体的操作日志。
    使用 entity_type + entity_id 实现多态关联。
    """
    __tablename__ = "activities"

    repository_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("repositories.id"), nullable=False)
    actor_id      = mapped_column(SAUuid(as_uuid=True), ForeignKey("users.id"), nullable=False)
    entity_type   = mapped_column(String(50), nullable=False)
    entity_id     = mapped_column(SAUuid(as_uuid=True), nullable=False)
    action        = mapped_column(String(50), nullable=False)
    details       = mapped_column(Text, nullable=True)

    # Dashboard 等活动流按 created_at 倒序取 Top-N，仓库维度筛选也很常见
    __table_args__ = (
        Index("ix_activities_created_at", "created_at"),
        Index("ix_activities_repo_created", "repository_id", "created_at"),
    )

    repository = relationship("Repository", backref="activities")
    actor      = relationship("User", backref="activities")
