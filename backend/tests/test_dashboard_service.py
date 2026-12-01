"""Dashboard 聚合服务的响应形状与聚合逻辑"""
import uuid

import pytest

from app.models.activity import Activity
from app.models.issue import Issue
from app.models.pull_request import PullRequest
from app.services.collaboration.dashboard_service import get_user_dashboard


@pytest.mark.asyncio
async def test_dashboard_aggregates_counts_and_activities(async_db, async_test_user, async_test_repo):
    """计数合并与活动流 join 后，响应字段与原实现保持一致"""
    async_db.add_all([
        PullRequest(
            repository_id=async_test_repo.id,
            pr_number=uuid.uuid4().hex[:32],
            title="开放 PR",
            source_branch="feature",
            target_branch="main",
            author_id=async_test_user.id,
            status="open",
        ),
        Issue(
            repository_id=async_test_repo.id,
            issue_number=uuid.uuid4().hex[:32],
            title="开放 Issue",
            author_id=async_test_user.id,
            status="open",
        ),
        Activity(
            repository_id=async_test_repo.id,
            actor_id=async_test_user.id,
            entity_type="repository",
            entity_id=async_test_repo.id,
            action="created",
        ),
    ])
    await async_db.commit()

    result = await get_user_dashboard(async_db, async_test_user.id)

    assert result["repo_count"] == 1
    assert result["open_prs"] == 1
    assert result["open_issues"] == 1
    assert len(result["recent_activities"]) == 1
    assert result["recent_activities"][0]["actor_username"] == async_test_user.username
    assert result["recent_activities"][0]["action"] == "created"
    assert "contributions_by_day" in result

    # 当前用户创建的 PR / Issue 出现在「最近」列表，且嵌套作者字段可序列化
    assert len(result["recent_prs"]) == 1
    assert result["recent_prs"][0]["title"] == "开放 PR"
    assert result["recent_prs"][0]["author"]["username"] == async_test_user.username
    assert len(result["recent_issues"]) == 1
    assert result["recent_issues"][0]["title"] == "开放 Issue"
    assert result["recent_issues"][0]["author"]["username"] == async_test_user.username


@pytest.mark.asyncio
async def test_dashboard_no_accessible_repos(async_db, async_test_user):
    """无仓库访问权时返回空聚合，不触碰计数查询"""
    result = await get_user_dashboard(async_db, async_test_user.id)

    assert result == {
        "repo_count": 0,
        "open_prs": 0,
        "open_issues": 0,
        "recent_activities": [],
        "recent_prs": [],
        "recent_issues": [],
        "contributions_by_day": {},
    }
