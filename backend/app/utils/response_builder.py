"""
响应构建工具模块

提供统一的响应构建函数，避免在多个服务中重复实现
"""
from typing import Optional, List, Dict, Any, Callable
from datetime import datetime

from sqlalchemy import inspect as sa_inspect


def _is_loaded(obj, attr: str) -> bool:
    """关系是否已被 eager load。

    异步会话下访问未加载的惰性关系会抛 ``MissingGreenlet``，所以可选关联
    （PR ↔ Issue、评审请求）在序列化前先探测一次，没加载就不放进响应，由
    需要它的接口显式预加载。
    """
    try:
        return attr not in sa_inspect(obj).unloaded
    except Exception:
        return False


def build_user_info(user, fields: Optional[List[str]] = None) -> Optional[Dict[str, Any]]:
    """
    构建用户信息字典（精简版，用于嵌套在其他响应中）

    Args:
        user: 用户模型对象
        fields: 需要包含的字段列表，默认包含 id, username, full_name

    Returns:
        dict: 用户信息字典，用户为None时返回None
    """
    if not user:
        return None

    if fields is None:
        fields = ["id", "username", "full_name"]

    result = {}
    for field in fields:
        if hasattr(user, field):
            result[field] = getattr(user, field)
    return result


def build_user_response(user) -> Dict[str, Any]:
    """
    构建完整用户响应数据

    Args:
        user: User 模型对象

    Returns:
        dict: 完整用户数据（不包含敏感字段如密码）
    """
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "avatar_url": user.avatar_url,
        "is_active": user.is_active,
        "is_admin": user.is_admin,
        "created_at": format_datetime(user.created_at),
        "updated_at": format_datetime(user.updated_at)
    }


def format_datetime(dt: Optional[datetime]) -> Optional[str]:
    """
    格式化日期时间为ISO格式字符串

    Args:
        dt: datetime对象

    Returns:
        str: ISO格式字符串，dt为None时返回None
    """
    return dt.isoformat() if dt else None


def build_label_response(label) -> Dict[str, Any]:
    """
    构建标签响应数据

    Args:
        label: Label 模型对象

    Returns:
        dict: 标签数据
    """
    return {
        "id": label.id,
        "name": label.name,
        "color": label.color,
        "description": label.description
    }


def build_issue_response(issue, include_details: bool = False) -> Dict[str, Any]:
    """
    构建 Issue 响应数据

    Args:
        issue: Issue 模型对象
        include_details: 是否包含详细信息（评论等）

    Returns:
        dict: Issue 数据
    """
    data = {
        "id": issue.id,
        "issue_number": issue.issue_number,
        "title": issue.title,
        "description": issue.description,
        "status": issue.status,
        "priority": issue.priority,
        "repository_id": issue.repository_id,
        "author": build_user_info(issue.author),
        "assignee": build_user_info(issue.assignee),
        "labels": [build_label_response(label) for label in issue.labels],
        "created_at": format_datetime(issue.created_at),
        "updated_at": format_datetime(issue.updated_at),
    }

    if issue.status == "closed":
        data["closed_by"] = build_user_info(issue.closer, ["id", "username"])

    if include_details:
        data["comments"] = [build_issue_comment_response(c) for c in issue.comments]

    # 关联 PR 需要调用方预加载 issue.pull_request_links(+pull_request)
    if _is_loaded(issue, "pull_request_links"):
        data["pull_requests"] = [
            build_issue_pull_request_response(link)
            for link in issue.pull_request_links
            if _is_loaded(link, "pull_request")
        ]

    return data


def build_issue_pull_request_response(link) -> Dict[str, Any]:
    """Issue 侧的关联 PR 摘要"""
    pr = link.pull_request
    return {
        "id": pr.id,
        "pr_number": pr.pr_number,
        "title": pr.title,
        "status": pr.status,
        "source_branch": pr.source_branch,
        "target_branch": pr.target_branch,
        "closes_on_merge": link.closes_on_merge,
        "linked_at": format_datetime(link.created_at),
    }


def build_pr_linked_issue_response(link) -> Dict[str, Any]:
    """PR 侧的关联 Issue 摘要"""
    issue = link.issue
    return {
        "id": issue.id,
        "issue_number": issue.issue_number,
        "title": issue.title,
        "status": issue.status,
        "priority": issue.priority,
        "closes_on_merge": link.closes_on_merge,
        "linked_at": format_datetime(link.created_at),
    }


def build_pr_review_request_response(request, review=None) -> Dict[str, Any]:
    """评审请求；state 从已提交的 PRReview 推导，未提交则为 pending"""
    return {
        "reviewer": build_user_info(request.reviewer),
        "state": review.status if review else "pending",
        "comment": review.comment if review else None,
        "requested_by": build_user_info(request.requester, ["id", "username"]),
        "requested_at": format_datetime(request.created_at),
        # 用 reviewed_at 而不是 updated_at：后者会被任何字段变动刷新
        # （历史上这里取 updated_at or created_at，评审被编辑后时间就漂移了）
        "reviewed_at": format_datetime(
            (review.reviewed_at or review.created_at) if review else None
        ),
    }


def build_issue_comment_response(comment) -> Dict[str, Any]:
    """
    构建 Issue 评论响应数据

    Args:
        comment: IssueComment 模型对象

    Returns:
        dict: 评论数据
    """
    return {
        "id": comment.id,
        "content": comment.content,
        "author": build_user_info(comment.author),
        "created_at": format_datetime(comment.created_at)
    }


def build_pr_response(pr, include_details: bool = False, include_reviewers: bool = False) -> Dict[str, Any]:
    """
    构建 Pull Request 响应数据

    Args:
        pr: PullRequest 模型对象
        include_details: 是否包含详细信息（评论、审查等）
        include_reviewers: 是否附带审查者摘要（列表页头像堆叠用）。
            需调用方已预加载 `pr.reviews`（含 reviewer），否则会触发懒加载 500。

    Returns:
        dict: PR 数据
    """
    data = {
        "id": pr.id,
        "pr_number": pr.pr_number,
        "title": pr.title,
        "description": pr.description,
        "source_branch": pr.source_branch,
        "target_branch": pr.target_branch,
        "status": pr.status,
        "repository_id": pr.repository_id,
        "is_draft": pr.is_draft,
        "diff_stats": None,
        "author": build_user_info(pr.author),
        "labels": [build_label_response(label) for label in pr.pr_labels],
        "created_at": format_datetime(pr.created_at),
        "updated_at": format_datetime(pr.updated_at),
    }

    if pr.status == "merged":
        data["merged_by"] = build_user_info(pr.merger, ["id", "username"])
        data["merged_commit_hash"] = pr.merged_commit_hash

    if include_reviewers:
        seen: set = set()
        reviewers = []
        for review in pr.reviews:
            reviewer = getattr(review, "reviewer", None)
            if reviewer is None or reviewer.id in seen:
                continue
            seen.add(reviewer.id)
            reviewers.append(build_user_info(reviewer))
        data["reviewers"] = reviewers
        data["review_count"] = len(pr.reviews)

    # 关联 Issue 与评审请求同样按需输出（需调用方预加载）
    if _is_loaded(pr, "issue_links"):
        data["linked_issues"] = [
            build_pr_linked_issue_response(link)
            for link in pr.issue_links
            if _is_loaded(link, "issue")
        ]

    if _is_loaded(pr, "review_requests"):
        review_by_user = {}
        if _is_loaded(pr, "reviews"):
            review_by_user = {r.reviewer_id: r for r in pr.reviews}
        data["review_requests"] = [
            build_pr_review_request_response(req, review_by_user.get(req.reviewer_id))
            for req in pr.review_requests
            if _is_loaded(req, "reviewer")
        ]

    if include_details:
        data["comments"] = [build_pr_comment_response(c) for c in pr.comments]
        data["reviews"] = [build_pr_review_response(r) for r in pr.reviews]

    return data


def build_pr_comment_response(comment) -> Dict[str, Any]:
    """
    构建 PR 评论响应数据

    Args:
        comment: PRComment 模型对象

    Returns:
        dict: 评论数据
    """
    return {
        "id": comment.id,
        "content": comment.content,
        "file_path": comment.file_path,
        "line_number": comment.line_number,
        "commit_hash": comment.commit_hash,
        "author": build_user_info(comment.author),
        "created_at": format_datetime(comment.created_at),
        "parent_id": comment.parent_id
    }


def build_pr_review_response(review) -> Dict[str, Any]:
    """
    构建 PR 审查响应数据

    Args:
        review: PRReview 模型对象

    Returns:
        dict: 审查数据
    """
    return {
        "id": review.id,
        "status": review.status,
        "comment": review.comment,
        "reviewer": build_user_info(review.reviewer),
        "created_at": format_datetime(review.created_at),
        "reviewed_at": format_datetime(
            review.reviewed_at or review.created_at
        ),
    }


def build_repo_response(
    repo,
    physical_exists: bool = False,
    languages: Optional[Dict[str, int]] = None,
) -> Dict[str, Any]:
    """
    构建仓库响应数据

    Args:
        repo: Repository 模型对象
        physical_exists: 物理仓库是否存在
        languages: 语言分布 {语言标识: 文件数}，默认空 dict

    Returns:
        dict: 仓库数据
    """
    return {
        "id": repo.id,
        "name": repo.name,
        "path": repo.path,
        "description": repo.description,
        "is_public": repo.is_public,
        "owner_id": repo.owner_id,
        "default_branch": repo.default_branch,
        "created_at": repo.created_at,
        "updated_at": repo.updated_at,
        "is_archived": repo.is_archived,
        "star_count": repo.star_count,
        "fork_count": repo.fork_count,
        "watch_count": repo.watch_count,
        "physical_exists": physical_exists,
        "status": {
            "initialized": physical_exists
        },
        "languages": languages or {},
    }


def build_pagination_response(
    items: List[Any],
    total: int,
    page: int,
    limit: int
) -> Dict[str, Any]:
    """
    构建分页响应数据

    Args:
        items: 当前页数据列表
        total: 总数量
        page: 当前页码
        limit: 每页数量

    Returns:
        dict: 分页响应数据
    """
    total_pages = (total + limit - 1) // limit if limit > 0 else 0

    return {
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "pages": total_pages,
        "has_next": page < total_pages,
        "has_prev": page > 1
    }


def build_list_response(
    items: List[Any],
    builder_func: Callable[[Any], Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """
    构建列表响应数据

    Args:
        items: 模型对象列表
        builder_func: 单个对象的构建函数

    Returns:
        list: 响应数据列表
    """
    return [builder_func(item) for item in items]


def build_branch_response(branch) -> Dict[str, Any]:
    """
    构建分支响应数据

    Args:
        branch: Branch 模型对象

    Returns:
        dict: 分支数据
    """
    return {
        "id": branch.id,
        "name": branch.name,
        "repository_id": branch.repository_id,
        "is_protected": branch.is_protected,
        "is_default": branch.is_default,
        "require_code_review": branch.require_code_review,
        "require_status_checks": branch.require_status_checks,
        "created_at": format_datetime(branch.created_at),
        "updated_at": format_datetime(branch.updated_at)
    }
