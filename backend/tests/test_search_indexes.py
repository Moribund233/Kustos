"""检索索引落地验证

代码检索有两条「非 B-tree」索引，缺了不会报错、只会静默劣化成全表扫描，
因此单独立用例断言它们真的建出来了、且查询计划确实用得上：

1. ``repo_search_chunks.content`` 的 ``pg_trgm`` GIN —— 支撑 ``ILIKE '%q%'``；
2. ``repo_search_embeddings.vector`` 的 HNSW（``vector_cosine_ops``）—— 支撑
   ``ORDER BY vector <=> q LIMIT k``。

测试库走 ``Base.metadata.create_all``（不经 Alembic），所以这里同时验证了
模型声明与迁移声明一致：模型上少了索引，本文件会失败。
"""
from sqlalchemy import text


def _indexdef(engine, table: str, index: str) -> str | None:
    """返回指定索引的 DDL；索引不存在时返回 None"""
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE tablename = :t AND indexname = :i"
            ),
            {"t": table, "i": index},
        ).first()
    return row[0] if row else None


def _explain(engine, sql: str) -> str:
    """返回查询计划文本（关掉顺序扫描，逼出索引路径）"""
    with engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL enable_seqscan = off")
        rows = conn.execute(text(f"EXPLAIN {sql}")).all()
    return "\n".join(str(r[0]) for r in rows)


def test_chunk_content_trigram_gin_index_exists(test_engine):
    """chunk 内容列的 trigram GIN 索引存在，且用的是 gin_trgm_ops"""
    ddl = _indexdef(test_engine, "repo_search_chunks", "ix_repo_search_chunks_content_trgm")
    assert ddl is not None, "repo_search_chunks.content 缺少 trigram GIN 索引"
    assert "USING gin" in ddl, ddl
    assert "gin_trgm_ops" in ddl, ddl


def test_chunk_content_ilike_uses_trigram_index(test_engine):
    """ILIKE '%q%' 的查询计划真的能走 trigram 索引（不是顺序扫描）"""
    plan = _explain(
        test_engine,
        "SELECT path FROM repo_search_chunks WHERE content ILIKE '%needle%'",
    )
    assert "ix_repo_search_chunks_content_trgm" in plan, plan


def test_embedding_hnsw_index_exists(test_engine):
    """embedding 向量列的 HNSW 索引存在，且与检索排序用的余弦算子一致"""
    ddl = _indexdef(test_engine, "repo_search_embeddings", "ix_repo_search_embeddings_hnsw")
    assert ddl is not None, "repo_search_embeddings.vector 缺少 HNSW 索引"
    assert "USING hnsw" in ddl, ddl
    assert "vector_cosine_ops" in ddl, ddl


def test_pg_trgm_extension_available(test_engine):
    """trigram GIN 依赖 pg_trgm 扩展——扩展缺失时索引根本建不出来"""
    with test_engine.connect() as conn:
        row = conn.execute(
            text("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'")
        ).first()
    assert row is not None, "测试库未启用 pg_trgm 扩展"
