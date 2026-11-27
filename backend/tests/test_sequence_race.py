"""
哈希编号分配与解析回归测试

Issue/PR 编号改为由实体 UUID 派生的 32 位十六进制；不再有自增序列与仓库行锁竞态。
并发创建用不同 UUID，编号天然不同；数据库复合唯一约束仍是最后一道兜底。
界面展示前 8 位短哈希，查询侧支持完整编号与唯一前缀两种写法。
"""
import asyncio
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.exception import NotFoundException
from app.models.issue import Issue
from app.models.pull_request import PullRequest
from app.models.uuid7 import generate_uuid7
from app.utils.db_utils import (
    derive_collab_number,
    get_issue_or_404,
    get_pull_request_or_404,
)


def _session_factory() -> async_sessionmaker:
    """独立会话工厂：两个会话各持连接，才能真实模拟并发写入。"""
    from app.models.async_db import get_async_session_maker

    maker = get_async_session_maker()
    assert maker is not None, "应用 session maker 未初始化"
    return maker


def test_derived_number_shape():
    """编号是 32 位小写十六进制，且由 UUID 唯一决定。"""
    identifier = uuid.uuid4()
    number = derive_collab_number(identifier)
    assert len(number) == 32
    assert all(c in "0123456789abcdef" for c in number)
    assert derive_collab_number(identifier) == number
    assert derive_collab_number(uuid.uuid4()) != number


async def test_concurrent_number_allocation(
    async_db, async_test_repo, async_test_user
):
    """并发创建：两个独立 UUID 派生出的编号必须不同。"""
    factory = _session_factory()

    async def allocate_and_insert():
        async with factory() as session:
            identifier = generate_uuid7()
            number = derive_collab_number(identifier)
            session.add(
                PullRequest(
                    id=identifier,
                    repository_id=async_test_repo.id,
                    pr_number=number,
                    title="race",
                    source_branch="feature",
                    target_branch="main",
                    author_id=async_test_user.id,
                    status="open",
                )
            )
            await session.commit()
            return number

    first, second = await asyncio.gather(
        allocate_and_insert(), allocate_and_insert()
    )

    assert first != second
    count = (
        await async_db.execute(
            select(func.count())
            .select_from(PullRequest)
            .filter(PullRequest.repository_id == async_test_repo.id)
        )
    ).scalar()
    assert count == 2


async def test_unique_constraint_blocks_duplicate_number(
    async_db: AsyncSession, async_test_repo, async_test_user
):
    """唯一约束兜底：直接插入重复编号必须被数据库拒绝。"""
    number = derive_collab_number(generate_uuid7())
    for title in ("first", "duplicate"):
        async_db.add(
            PullRequest(
                id=generate_uuid7(),
                repository_id=async_test_repo.id,
                pr_number=number,
                title=title,
                source_branch="a",
                target_branch="b",
                author_id=async_test_user.id,
                status="open",
            )
        )
        if title == "first":
            await async_db.commit()

    with pytest.raises(Exception) as exc_info:
        await async_db.commit()

    assert "uq_pull_requests_repo_number" in str(exc_info.value) or \
        "unique" in str(exc_info.value).lower()
    await async_db.rollback()


async def test_prefix_lookup(async_db: AsyncSession, async_test_repo, async_test_user):
    """完整编号与唯一前缀都能定位到同一条 Issue；前缀撞车按未找到处理。"""
    issue = Issue(
        id=generate_uuid7(),
        repository_id=async_test_repo.id,
        issue_number=derive_collab_number(generate_uuid7()),
        title="prefix lookup",
        author_id=async_test_user.id,
        status="open",
        priority="medium",
    )
    async_db.add(issue)
    await async_db.commit()

    found = await get_issue_or_404(async_db, async_test_repo.id, issue.issue_number)
    assert found.id == issue.id
    short = await get_issue_or_404(async_db, async_test_repo.id, issue.issue_number[:8])
    assert short.id == issue.id

    # 人为造一条前缀相同的编号，短前缀不再唯一 → 404，绝不猜一个
    collide = Issue(
        id=generate_uuid7(),
        repository_id=async_test_repo.id,
        issue_number=issue.issue_number[:8] + "0" * 24,
        title="collision",
        author_id=async_test_user.id,
        status="open",
        priority="medium",
    )
    async_db.add(collide)
    await async_db.commit()
    with pytest.raises(NotFoundException):
        await get_issue_or_404(async_db, async_test_repo.id, issue.issue_number[:8])
