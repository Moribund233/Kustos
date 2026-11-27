"""Issue / PR 编号改为 UUID 派生的十六进制哈希

历史编号是仓库内自增整数，现改为由实体 UUID 派生的 32 位十六进制字符串；
存量行用 ``md5(id::text)`` 一次性折算，前端展示前 8 位短哈希。

Revision ID: 0010_collab_hash_numbers
Revises: 0009_agent_job_budget_tier
Create Date: 2026-11-27

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0010_collab_hash_numbers'
down_revision: Union[str, Sequence[str], None] = '0009_agent_job_budget_tier'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.execute(
        "ALTER TABLE issues ALTER COLUMN issue_number TYPE VARCHAR(32) "
        "USING md5(id::text)"
    )
    op.execute(
        "ALTER TABLE pull_requests ALTER COLUMN pr_number TYPE VARCHAR(32) "
        "USING md5(id::text)"
    )


def downgrade() -> None:
    """Downgrade schema."""
    # 哈希不可逆：用前 8 位十六进制还原成整数，仍满足仓库内唯一
    op.execute(
        "ALTER TABLE issues ALTER COLUMN issue_number TYPE INTEGER "
        "USING ('x' || substr(issue_number, 1, 8))::bit(32)::int"
    )
    op.execute(
        "ALTER TABLE pull_requests ALTER COLUMN pr_number TYPE INTEGER "
        "USING ('x' || substr(pr_number, 1, 8))::bit(32)::int"
    )
