"""代码块向量索引（语义检索）。

每个 chunk 一条向量记录，`(repository_id, path, chunk_index, model)` 唯一。
向量列是 pgvector 的 ``vector(1536)``，近邻检索（``<=>``）在库内完成。
"""
from sqlalchemy import (
    Index, Integer, String, ForeignKey, UniqueConstraint, Uuid as SAUuid,
)
from sqlalchemy.orm import mapped_column

from app.models.base import TimestampMixin
from app.models.vector_type import VECTOR_DIM, PgVector


class RepoSearchEmbedding(TimestampMixin):
    """仓库内单个代码块的 embedding"""
    __tablename__ = "repo_search_embeddings"

    repository_id = mapped_column(
        SAUuid(as_uuid=True), ForeignKey("repositories.id"), nullable=False, index=True
    )
    path = mapped_column(String(1024), nullable=False)
    chunk_index = mapped_column(Integer, nullable=False)
    model = mapped_column(String(128), nullable=False)
    dim = mapped_column(Integer, nullable=False, default=0)
    vector = mapped_column(PgVector(VECTOR_DIM), nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "repository_id", "path", "chunk_index", "model", name="uq_repo_search_embedding"
        ),
        # 语义检索的排序键是 ``vector <=> q``（余弦距离），没有 ANN 索引时
        # 每次查询都要把候选行全读出来算距离。HNSW + vector_cosine_ops 让
        # ``ORDER BY ... LIMIT k`` 走图遍历；m/ef_construction 取 pgvector 默认档。
        Index(
            "ix_repo_search_embeddings_hnsw",
            "vector",
            postgresql_using="hnsw",
            postgresql_ops={"vector": "vector_cosine_ops"},
            postgresql_with={"m": 16, "ef_construction": 64},
        ),
    )
