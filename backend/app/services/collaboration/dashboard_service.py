"""
用户 Dashboard 聚合服务

为当前登录用户提供跨仓库的统计、动态、最近 PR/Issue 聚合数据。
"""
import uuid
from datetime import datetime, timedelta
from sqlalchemy import select, func
from sqlalchemy.orm import joinedload, selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.repository import Repository
from app.models.pull_request import PullRequest, PRReview
from app.models.pr_review_request import PRReviewRequest
from app.models.issue import Issue
from app.models.activity import Activity
from app.models.build_status import BuildStatus
from app.models.user import User
from app.services.repository.repository_service import get_accessible_repository_ids
from app.utils.response_builder import build_pr_response, build_issue_response

CONTRIBUTION_DAYS = 30


async def get_user_dashboard(db: AsyncSession, user_id: uuid.UUID, limit: int = 10) -> dict:
    """
    获取当前用户的 Dashboard 聚合数据

    Args:
        db: 异步数据库会话
        user_id: 当前用户ID
        limit: 最近活动/PR/Issue 返回条数

    Returns:
        dict: Dashboard 数据
    """
    accessible_ids = await get_accessible_repository_ids(db, user_id)

    # 可访问仓库总数
    repo_count = len(accessible_ids)

    # 跨仓库未关闭 PR / Issue 数：两条条件计数合并为一次数据库往返
    open_pr_count = 0
    open_issue_count = 0
    if accessible_ids:
        open_pr_count_subquery = (
            select(func.count())
            .select_from(PullRequest)
            .filter(
                PullRequest.repository_id.in_(accessible_ids),
                PullRequest.status == "open"
            )
            .scalar_subquery()
        )
        open_issue_count_subquery = (
            select(func.count())
            .select_from(Issue)
            .filter(
                Issue.repository_id.in_(accessible_ids),
                Issue.status == "open"
            )
            .scalar_subquery()
        )
        counts = (await db.execute(
            select(open_pr_count_subquery, open_issue_count_subquery)
        )).one()
        open_pr_count = counts[0] or 0
        open_issue_count = counts[1] or 0

    # 最近活动流（用户可访问仓库内的所有活动）
    recent_activities = []
    if accessible_ids:
        result = await db.execute(
            select(Activity)
            .options(joinedload(Activity.actor))
            .filter(Activity.repository_id.in_(accessible_ids))
            .order_by(Activity.created_at.desc())
            .limit(limit)
        )
        activities = result.scalars().all()
        recent_activities = [
            {
                "id": a.id,
                "repository_id": a.repository_id,
                "actor_id": a.actor_id,
                "actor_username": a.actor.username if a.actor else None,
                "entity_type": a.entity_type,
                "entity_id": a.entity_id,
                "action": a.action,
                "details": a.details,
                "created_at": a.created_at.isoformat() if a.created_at else None,
            }
            for a in activities
        ]

    # 最近 30 天按日活动聚合（贡献图真实数据）
    contributions_by_day = {}
    if accessible_ids:
        since = datetime.now() - timedelta(days=CONTRIBUTION_DAYS)
        day_expr = func.date(Activity.created_at)
        rows = (await db.execute(
            select(day_expr, func.count())
            .filter(
                Activity.repository_id.in_(accessible_ids),
                Activity.created_at >= since,
            )
            .group_by(day_expr)
        )).all()
        contributions_by_day = {str(day): count for day, count in rows}

    # 我最近创建的 PR
    recent_prs = []
    if accessible_ids:
        result = await db.execute(
            select(PullRequest)
            .options(
                joinedload(PullRequest.author),
                joinedload(PullRequest.merger),
                selectinload(PullRequest.pr_labels),
            )
            .filter(
                PullRequest.repository_id.in_(accessible_ids),
                PullRequest.author_id == user_id,
            )
            .order_by(PullRequest.created_at.desc())
            .limit(limit)
        )
        recent_prs = [build_pr_response(pr) for pr in result.scalars().all()]

    # 我创建或指派给我的 Issue
    recent_issues = []
    if accessible_ids:
        result = await db.execute(
            select(Issue)
            .options(
                joinedload(Issue.author),
                joinedload(Issue.assignee),
                joinedload(Issue.closer),
                selectinload(Issue.labels)
            )
            .filter(
                Issue.repository_id.in_(accessible_ids),
                (Issue.author_id == user_id) | (Issue.assignee_id == user_id)
            )
            .order_by(Issue.created_at.desc())
            .limit(limit)
        )
        recent_issues = [build_issue_response(issue) for issue in result.scalars().all()]

    return {
        "repo_count": repo_count,
        "open_prs": open_pr_count,
        "open_issues": open_issue_count,
        "recent_activities": recent_activities,
        "recent_prs": recent_prs,
        "recent_issues": recent_issues,
        "contributions_by_day": contributions_by_day,
    }


async def list_review_requests_for_user(
    db: AsyncSession, user_id: uuid.UUID, limit: int = 10
) -> list[dict]:
    """
    获取待当前用户审阅的开放 PR 列表

    以评审请求表 ``pr_review_requests`` 为驱动表：只有被显式请求评审的人才会
    出现在这里。已经在 ``pr_reviews`` 表里给出结论（approved /
    changes_requested）的请求视为已处理，不再返回；仍需等待该用户审阅的
    pending 请求才算「待审阅」。

    Args:
        db: 异步数据库会话
        user_id: 当前用户ID
        limit: 返回条数

    Returns:
        list[dict]: PR 摘要列表（含仓库路径与作者用户名）
    """
    accessible_ids = await get_accessible_repository_ids(db, user_id)
    if not accessible_ids:
        return []

    stmt = (
        select(PullRequest)
        .join(PRReviewRequest, PRReviewRequest.pull_request_id == PullRequest.id)
        .outerjoin(
            PRReview,
            (PRReview.pull_request_id == PullRequest.id)
            & (PRReview.reviewer_id == user_id),
        )
        .options(
            selectinload(PullRequest.author),
            selectinload(PullRequest.repository),
        )
        .filter(
            PRReviewRequest.reviewer_id == user_id,
            PullRequest.status == "open",
            PullRequest.repository_id.in_(accessible_ids),
            # 已提交评审结论的不再算「待审阅」；pending 结论等同于尚未评审
            (PRReview.id.is_(None)) | (PRReview.status == "pending"),
        )
        .distinct()
        .order_by(PullRequest.created_at.desc())
        .limit(limit)
    )
    prs = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id": str(pr.id),
            "pr_number": pr.pr_number,
            "title": pr.title,
            "status": pr.status,
            "repository_id": str(pr.repository_id),
            "repository_path": pr.repository.path if pr.repository else None,
            "author_username": pr.author.username if pr.author else None,
            "created_at": pr.created_at.isoformat() if pr.created_at else None,
        }
        for pr in prs
    ]


async def list_recent_builds_for_user(
    db: AsyncSession, user_id: uuid.UUID, limit: int = 10
) -> list[dict]:
    """
    获取当前用户可访问仓库的最近构建记录

    Args:
        db: 异步数据库会话
        user_id: 当前用户ID
        limit: 返回条数

    Returns:
        list[dict]: 构建记录列表（含仓库路径）
    """
    accessible_ids = await get_accessible_repository_ids(db, user_id)
    if not accessible_ids:
        return []

    stmt = (
        select(BuildStatus, Repository.path.label("repo_path"))
        .join(Repository, Repository.id == BuildStatus.repo_id)
        .filter(BuildStatus.repo_id.in_(accessible_ids))
        .order_by(BuildStatus.created_at.desc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id": str(build.id),
            "repository_id": str(build.repo_id),
            "repository_path": repo_path,
            "branch": build.branch,
            "commit_sha": build.commit_sha,
            "commit_message": build.commit_message,
            "status": build.status,
            "started_at": build.started_at.isoformat() if build.started_at else None,
            "created_at": build.created_at.isoformat() if build.created_at else None,
        }
        for build, repo_path in rows
    ]


async def list_top_contributors_for_user(
    db: AsyncSession,
    user_id: uuid.UUID,
    days: int = CONTRIBUTION_DAYS,
    limit: int = 8,
) -> list[dict]:
    """
    获取近 N 天可访问仓库的贡献者排行（按活动数）

    Args:
        db: 异步数据库会话
        user_id: 当前用户ID（用于圈定可访问仓库）
        days: 统计窗口天数
        limit: 返回条数

    Returns:
        list[dict]: 贡献者列表（用户名 + 活动数）
    """
    accessible_ids = await get_accessible_repository_ids(db, user_id)
    if not accessible_ids:
        return []

    since = datetime.now() - timedelta(days=max(1, days))
    stmt = (
        select(User.id, User.username, func.count().label("cnt"))
        .join(Activity, Activity.actor_id == User.id)
        .filter(
            Activity.repository_id.in_(accessible_ids),
            Activity.created_at >= since,
        )
        .group_by(User.id, User.username)
        .order_by(func.count().desc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()
    return [
        {"user_id": str(uid), "username": username, "count": cnt}
        for uid, username, cnt in rows
    ]
