"""Dashboard 聚合查询索引

Dashboard 活动流按 created_at 倒序取 Top-N，未建索引时 5 万行活动表每次都要
全表扫描 + top-N heapsort；可访问仓库内的 PR/Issue 按状态计数也是高频查询。
本迁移补上四条 B-tree 索引，模型侧 __table_args__ 同步声明（测试库 create_all
与生产迁移同源）。

普通升序索引可被 PostgreSQL 反向扫描，``ORDER BY created_at DESC LIMIT N``
与显式 DESC 索引同样走 Index Scan Backward，无需单独建 DESC 索引。

Revision ID: 0011_dashboard_indexes
Revises: 0010_collab_hash_numbers
Create Date: 2026-12-01

"""
from typing import Sequence, Union

from alembic import op


revision: str = '0011_dashboard_indexes'
down_revision: Union[str, Sequence[str], None] = '0010_collab_hash_numbers'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_index('ix_activities_created_at', 'activities', ['created_at'])
    op.create_index('ix_activities_repo_created', 'activities', ['repository_id', 'created_at'])
    op.create_index('ix_issues_repo_status', 'issues', ['repository_id', 'status'])
    op.create_index('ix_pr_repo_status', 'pull_requests', ['repository_id', 'status'])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('ix_pr_repo_status', table_name='pull_requests')
    op.drop_index('ix_issues_repo_status', table_name='issues')
    op.drop_index('ix_activities_repo_created', table_name='activities')
    op.drop_index('ix_activities_created_at', table_name='activities')
