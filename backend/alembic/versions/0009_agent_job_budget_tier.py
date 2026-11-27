"""agent job budget tier

为 ``agent_jobs`` 增加 ``budget_tier`` 列，记录作业创建时选择的
「标准 / 快速」档；缺省为 ``standard``，旧作业自然沿用原有限额。

Revision ID: 0009_agent_job_budget_tier
Revises: 0008_email_tokens
Create Date: 2026-11-26

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0009_agent_job_budget_tier'
down_revision: Union[str, Sequence[str], None] = '0008_email_tokens'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'agent_jobs',
        sa.Column(
            'budget_tier', sa.String(length=16), nullable=False,
            server_default='standard',
        ),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('agent_jobs', 'budget_tier')
