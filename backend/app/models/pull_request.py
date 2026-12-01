from sqlalchemy import Boolean, DateTime, Integer, String, Text, ForeignKey, Index, UniqueConstraint, Uuid as SAUuid
from sqlalchemy.orm import relationship, backref, mapped_column
from app.models.base import TimestampMixin


class PullRequest(TimestampMixin):
    """
    Pull Request 数据模型
    
    存储代码合并请求信息，支持代码审查流程
    """
    __tablename__ = "pull_requests"
    __table_args__ = (
        UniqueConstraint("repository_id", "pr_number", name="uq_pull_requests_repo_number"),
        Index("ix_pr_repo_status", "repository_id", "status"),
    )
    
    repository_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("repositories.id"), nullable=False)
    """所属仓库ID"""
    
    pr_number = mapped_column(String(32), nullable=False)
    """PR 编号（UUID 派生的 32 位十六进制，每个仓库内唯一）"""
    
    title = mapped_column(String(255), nullable=False)
    """PR 标题"""
    
    description = mapped_column(Text, nullable=True)
    """PR 描述（支持 Markdown）"""
    
    source_branch = mapped_column(String(100), nullable=False)
    """源分支（要合并的分支）"""
    
    target_branch = mapped_column(String(100), nullable=False)
    """目标分支（合并到的分支）"""
    
    author_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("users.id"), nullable=False)
    """创建者ID"""
    
    status = mapped_column(String(20), default="open")
    """PR 状态：open/merged/closed"""

    is_draft = mapped_column(Boolean, default=False)
    """是否为草稿 PR"""
    
    # 合并相关信息
    merged_by = mapped_column(SAUuid(as_uuid=True), ForeignKey("users.id"), nullable=True)
    """合并者ID"""
    
    merged_commit_hash = mapped_column(String(40), nullable=True)
    """合并后的提交哈希"""
    
    # 关联关系
    repository = relationship("Repository", backref="pull_requests")
    author = relationship("User", foreign_keys=[author_id], backref="created_prs")
    merger = relationship("User", foreign_keys=[merged_by], backref="merged_prs")
    
    # 关联的评论和审查
    comments = relationship("PRComment", back_populates="pull_request", cascade="all, delete-orphan")
    reviews = relationship("PRReview", back_populates="pull_request", cascade="all, delete-orphan")

    # 关联的 Issue 与被请求的评审人（请求 ≠ 已提交的评审，见对应模型注释）
    issue_links = relationship(
        "PullRequestIssueLink",
        back_populates="pull_request",
        cascade="all, delete-orphan",
        order_by="PullRequestIssueLink.created_at",
    )
    review_requests = relationship(
        "PRReviewRequest",
        back_populates="pull_request",
        cascade="all, delete-orphan",
        order_by="PRReviewRequest.created_at",
    )


class PRComment(TimestampMixin):
    """
    PR 评论模型
    
    支持行级评论和一般评论
    """
    __tablename__ = "pr_comments"
    
    pull_request_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("pull_requests.id"), nullable=False)
    """所属 PR ID"""
    
    author_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("users.id"), nullable=False)
    """评论作者ID"""
    
    content = mapped_column(Text, nullable=False)
    """评论内容"""
    
    # 行级评论定位
    file_path = mapped_column(String(500), nullable=True)
    """评论的文件路径（行级评论时必填）"""
    
    line_number = mapped_column(Integer, nullable=True)
    """行号（行级评论时必填）"""
    
    commit_hash = mapped_column(String(40), nullable=True)
    """评论针对的提交哈希"""
    
    parent_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("pr_comments.id"), nullable=True)
    """父评论ID（支持回复）"""
    
    # 关联关系
    pull_request = relationship("PullRequest", back_populates="comments")
    author = relationship("User", backref="pr_comments")
    replies = relationship("PRComment", backref=backref("parent", remote_side="PRComment.id"))


class PRReview(TimestampMixin):
    """
    PR 审查记录模型
    
    记录用户对 PR 的审查状态和意见
    """
    __tablename__ = "pr_reviews"
    
    pull_request_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("pull_requests.id"), nullable=False)
    """所属 PR ID"""
    
    reviewer_id = mapped_column(SAUuid(as_uuid=True), ForeignKey("users.id"), nullable=False)
    """审查者ID"""
    
    status = mapped_column(String(20), nullable=False, default="pending")
    """审查状态：pending/approved/changes_requested"""
    
    comment = mapped_column(Text, nullable=True)
    """审查意见"""

    reviewed_at = mapped_column(DateTime(timezone=True), nullable=True)
    """最近一次提交结论的时间

    与 ``updated_at`` 分开：``updated_at`` 由 ORM 兜底刷新，任何字段变动（含
    后台批处理、将来加的字段）都会顺带改写它，不能当作「评审时间」用。
    """
    
    # 关联关系
    pull_request = relationship("PullRequest", back_populates="reviews")
    reviewer = relationship("User", backref="pr_reviews")
