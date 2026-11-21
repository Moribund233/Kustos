"""search vector indexes

补齐代码检索的两条索引，此前只有 B-tree：

1. ``repo_search_chunks.content`` 的子串检索（``ILIKE '%q%'``）靠 trigram GIN，
   缺索引时每次搜索都全表扫 chunk；
2. ``repo_search_embeddings.vector`` 的余弦近邻（``<=>``）靠 HNSW，
   缺索引时每查询都要取出候选行逐条算距离。

模型侧已在 ``__table_args__`` 声明这两个索引（测试库走 ``create_all``，与迁移
必须同源），本迁移负责把 ``pg_trgm`` 扩展建出来并落到生产库。

索引刻意不用 ``CONCURRENTLY``：Alembic 迁移在事务内执行，而并发建索引不能进
事务块。chunk/embedding 表由索引重建流程整体重写，一次性的写阻塞可以接受。

Revision ID: 0007_search_vector_indexes
Revises: 0006_pr_review_reviewed_at
Create Date: 2026-11-21

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '0007_search_vector_indexes'
down_revision: Union[str, Sequence[str], None] = '0006_pr_review_reviewed_at'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # trigram 运算符类来自 pg_trgm（PostgreSQL contrib），缺扩展则建索引报错
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_index(
        'ix_repo_search_chunks_content_trgm',
        'repo_search_chunks',
        ['content'],
        unique=False,
        postgresql_using='gin',
        postgresql_ops={'content': 'gin_trgm_ops'},
    )
    op.create_index(
        'ix_repo_search_embeddings_hnsw',
        'repo_search_embeddings',
        ['vector'],
        unique=False,
        postgresql_using='hnsw',
        postgresql_ops={'vector': 'vector_cosine_ops'},
        postgresql_with={'m': 16, 'ef_construction': 64},
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('ix_repo_search_embeddings_hnsw', table_name='repo_search_embeddings')
    op.drop_index('ix_repo_search_chunks_content_trgm', table_name='repo_search_chunks')
    # 不 DROP EXTENSION pg_trgm：扩展是库级共享对象，其他索引可能也在用，
    # 连带删除的破坏面比留下一个空扩展大得多。
