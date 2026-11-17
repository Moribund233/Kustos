"""pr review reviewed_at

给 ``pr_reviews`` 增加显式的 ``reviewed_at``：之前对外返回的评审时间取自
``updated_at or created_at``，而 ``updated_at`` 由 ORM 在**任何**字段变动时刷新，
评审被后续编辑（哪怕只是补一句 comment）就会把「评审时间」改到编辑时刻。

新增列后按 ``COALESCE(updated_at, created_at)`` 回填一次历史数据 —— 这是旧口径
能给出的最好近似，回填后新写入走显式赋值，不再漂移。

Revision ID: 0006_pr_review_reviewed_at
Revises: 0005_pkce_auth_codes
Create Date: 2026-11-17

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0006_pr_review_reviewed_at'
down_revision: Union[str, Sequence[str], None] = '0005_pkce_auth_codes'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'pr_reviews',
        sa.Column('reviewed_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.execute(
        "UPDATE pr_reviews "
        "SET reviewed_at = COALESCE(updated_at, created_at) "
        "WHERE reviewed_at IS NULL"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('pr_reviews', 'reviewed_at')
