"""
Pull Request 服务层

处理 Pull Request 相关的所有业务逻辑
"""
import os
import asyncio
from datetime import datetime, timezone
from typing import List, Optional, Dict, Any
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload
import uuid
from sqlalchemy import select

from app.models import (
    BuildStatus,
    PRReview,
    PRReviewRequest,
    PRComment,
    PullRequest,
    PullRequestIssueLink,
    User,
)
from app.services.repository.repository_service import get_accessible_repository_ids
from app.core.exception import ValidationException, NotFoundException, AuthorizationException
from app.core.permissions import Action, ensure_author_or_admin, has_repo_action
from app.utils.response_builder import (
    build_pr_response,
    build_pr_comment_response,
    build_pr_review_response,
    build_pagination_response
)
from app.models.uuid7 import generate_uuid7
from app.utils.db_utils import paginate, derive_collab_number, get_pull_request_or_404, number_matches
from app.utils.git_utils import (
    GitService,
    get_repository_path,
    get_repository_storage_path,
    resolve_ref_commit,
)
from app.services.integration.build_service import BuildService
from app.services.search.search_service import SearchService
from app.services.messaging import notification_events
from app.services.repository.activity_service import try_record_activity
from app.services.collaboration.pr_activity_service import record_activity as record_pr_activity
from app.services.collaboration.pr_issue_link_service import (
    auto_link_from_description,
    close_linked_issues,
)
from app.services.realtime.event_service import (
    broadcast_pr_opened, broadcast_pr_closed,
    broadcast_pr_comment_added, broadcast_pr_review_submitted,
)
from app.services.realtime.room_service import RoomService
import logging

logger = logging.getLogger(__name__)


def _pr_response_options() -> tuple:
    """build_pr_response 会读取的关联。

    放进函数而不是模块常量：``pr_labels`` 是 PRLabel 侧定义的 backref，
    模块导入阶段可能还没配置到 mapper 上。
    """
    return (
        selectinload(PullRequest.author),
        selectinload(PullRequest.merger),
        selectinload(PullRequest.pr_labels),
        selectinload(PullRequest.issue_links).joinedload(PullRequestIssueLink.issue),
        selectinload(PullRequest.review_requests).joinedload(PRReviewRequest.reviewer),
    )


async def _reload_for_response(db: AsyncSession, pr: PullRequest) -> PullRequest:
    """按响应所需的预加载重取一次 PR（写入后刷新，避免异步惰性加载）。"""
    result = await db.execute(
        select(PullRequest)
        .options(*_pr_response_options())
        .filter(PullRequest.id == pr.id)
        .execution_options(populate_existing=True)
    )
    return result.unique().scalar_one()


async def list_pull_requests(
    db: AsyncSession,
    repository_id: uuid.UUID,
    status: Optional[str] = None,
    author_id: Optional[uuid.UUID] = None,
    page: int = 1,
    limit: int = 20
) -> Dict[str, Any]:
    """
    获取 PR 列表

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        status: 状态筛选（open/merged/closed）
        author_id: 作者ID筛选
        page: 页码
        limit: 每页数量

    Returns:
        dict: 包含 PR 列表和分页信息
    """
    stmt = (
        select(PullRequest)
        .options(
            # build_pr_response 会访问 author/merger/pr_labels，
            # AsyncSession 下未预加载的关联触发同步懒加载会 500
            selectinload(PullRequest.author),
            selectinload(PullRequest.merger),
            selectinload(PullRequest.pr_labels),
            selectinload(PullRequest.reviews).selectinload(PRReview.reviewer),
            selectinload(PullRequest.issue_links).joinedload(PullRequestIssueLink.issue),
        )
        .filter(PullRequest.repository_id == repository_id)
    )

    if status:
        stmt = stmt.filter(PullRequest.status == status)

    if author_id:
        stmt = stmt.filter(PullRequest.author_id == author_id)

    stmt = stmt.order_by(PullRequest.created_at.desc())
    prs, total = await paginate(db, stmt, page, limit)

    return build_pagination_response(
        items=[build_pr_response(pr, include_reviewers=True) for pr in prs],
        total=total,
        page=page,
        limit=limit
    )


async def list_pull_requests_for_user(
    db: AsyncSession,
    user_id: uuid.UUID,
    status: Optional[str] = None,
    page: int = 1,
    limit: int = 20
) -> Dict[str, Any]:
    """
    获取当前用户相关的跨仓库 PR 列表

    仅返回用户可访问仓库中，由该用户创建的 PR。

    Args:
        db: 异步数据库会话
        user_id: 当前用户ID
        status: 状态筛选（open/merged/closed）
        page: 页码
        limit: 每页数量

    Returns:
        dict: 包含 PR 列表和分页信息
    """
    accessible_ids = await get_accessible_repository_ids(db, user_id)

    if not accessible_ids:
        return build_pagination_response(items=[], total=0, page=page, limit=limit)

    stmt = (
        select(PullRequest)
        .options(
            selectinload(PullRequest.author),
            selectinload(PullRequest.repository),
            selectinload(PullRequest.merger),
            selectinload(PullRequest.pr_labels),
            selectinload(PullRequest.reviews).selectinload(PRReview.reviewer),
            selectinload(PullRequest.issue_links).joinedload(PullRequestIssueLink.issue),
        )
        .filter(PullRequest.repository_id.in_(accessible_ids))
        .filter(PullRequest.author_id == user_id)
    )

    if status:
        stmt = stmt.filter(PullRequest.status == status)

    stmt = stmt.order_by(PullRequest.created_at.desc())
    prs, total = await paginate(db, stmt, page, limit)

    return build_pagination_response(
        items=[build_pr_response(pr, include_reviewers=True) for pr in prs],
        total=total,
        page=page,
        limit=limit
    )


async def get_pull_request(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    include_details: bool = False
) -> dict:
    """
    获取 PR 详情

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        include_details: 是否包含详细信息

    Returns:
        dict: PR 详情

    Raises:
        NotFoundException: PR 不存在
    """
    # 使用 joinedload 预加载关联数据，避免 N+1 查询
    stmt = select(PullRequest).filter(
        PullRequest.repository_id == repository_id,
        number_matches(PullRequest.pr_number, pr_number)
    )

    # 预加载关联数据
    stmt = stmt.options(
        joinedload(PullRequest.author),
        joinedload(PullRequest.merger),
        selectinload(PullRequest.pr_labels),
        selectinload(PullRequest.issue_links).joinedload(PullRequestIssueLink.issue),
        selectinload(PullRequest.review_requests).joinedload(PRReviewRequest.reviewer),
    )

    if include_details:
        stmt = stmt.options(
            joinedload(PullRequest.comments).joinedload(PRComment.author),
            joinedload(PullRequest.reviews).joinedload(PRReview.reviewer)
        )

    result = await db.execute(stmt.limit(2))
    prs = result.unique().scalars().all()

    if len(prs) != 1:
        raise NotFoundException(detail="Pull request not found", error_code="pr_not_found")

    return build_pr_response(prs[0], include_details=include_details)


async def create_pull_request(
    db: AsyncSession,
    repository_id: uuid.UUID,
    author_id: uuid.UUID,
    title: str,
    description: Optional[str],
    source_branch: str,
    target_branch: str
) -> dict:
    """
    创建 Pull Request

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        author_id: 作者ID
        title: 标题
        description: 描述
        source_branch: 源分支
        target_branch: 目标分支

    Returns:
        dict: 创建的 PR 数据

    Raises:
        ValidationException: 参数验证失败
    """
    # 验证参数
    if not title or not title.strip():
        raise ValidationException(detail="Title is required", error_code="pr_title_required")

    if source_branch == target_branch:
        raise ValidationException(detail="Source and target branches cannot be the same", error_code="pr_branches_same")

    # 编号由实体 UUID 派生：先定 id，再算 32 位十六进制编号
    entity_id = generate_uuid7()
    pr_number = derive_collab_number(entity_id)

    # 创建 PR
    pr = PullRequest(
        id=entity_id,
        repository_id=repository_id,
        pr_number=pr_number,
        title=title.strip(),
        description=description,
        source_branch=source_branch,
        target_branch=target_branch,
        author_id=author_id,
        status="open"
    )

    db.add(pr)
    await db.flush()
    await db.refresh(pr)

    # "Fixes #12" 这类引用在创建时落成关联边，之后合并即可关闭 Issue
    await auto_link_from_description(db, pr, author_id)
    pr = await _reload_for_response(db, pr)

    # 作者名在两个地方要用（广播与通知），先取出来——
    # 放进下面那个 try 里会让通知路径拿到可能未绑定的变量
    author_result = await db.execute(select(User).filter(User.id == author_id))
    author = author_result.scalar_one_or_none()
    author_username = author.username if author else "unknown"

    try:
        room = await RoomService.get_repository_room(db, repository_id)
        if room:
            await broadcast_pr_opened(
                room_id=room.id, pr_id=pr.id, title=pr.title,
                opener_id=author_id, opener_username=author_username,
            )
    except Exception as e:
        logger.warning("Failed to broadcast PR opened event: %s", e)

    # Dashboard 活动流埋点
    await try_record_activity(
        repository_id=repository_id, actor_id=author_id,
        entity_type="pull_request", entity_id=pr.id,
        action="opened", details=pr.title, db=db,
    )

    # 站内通知：仓库关注者
    await notification_events.notify_pull_request_opened(
        db,
        repository_id=repository_id,
        pr_id=pr.id,
        pr_number=pr.pr_number,
        title=pr.title,
        actor_id=author_id,
        actor_username=author_username,
    )

    return build_pr_response(pr)


async def publish_draft(repo_id: uuid.UUID, pr_number: str, user_id: uuid.UUID, db: AsyncSession) -> dict:
    """发布草稿 PR 为正式 PR"""
    from app.utils.db_utils import get_pull_request_or_404
    from app.core.permissions import ensure_author_or_admin

    pr = await get_pull_request_or_404(db, repo_id, pr_number)
    if not pr.is_draft:
        raise ValidationException(detail="Pull request is not a draft", error_code="pr_not_draft")

    await ensure_author_or_admin(db, pr.author_id, user_id, repo_id, "publish this draft")
    pr.is_draft = False
    await db.flush()
    await db.refresh(pr)
    await auto_link_from_description(db, pr, user_id)
    pr = await _reload_for_response(db, pr)

    return build_pr_response(pr)


async def update_pull_request(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    user_id: uuid.UUID,
    title: Optional[str] = None,
    description: Optional[str] = None
) -> dict:
    """
    更新 Pull Request

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        user_id: 当前用户ID
        title: 新标题
        description: 新描述

    Returns:
        dict: 更新后的 PR 数据

    Raises:
        NotFoundException: PR 不存在
        ForbiddenException: 无权限修改
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    # 使用工具函数检查权限（作者或管理员）
    await ensure_author_or_admin(
        db, pr.author_id, user_id, repository_id, "update this pull request"
    )

    # 已合并或关闭的 PR 不能修改
    if pr.status != "open":
        raise ValidationException(detail=f"Cannot update {pr.status} pull request", error_code="pr_invalid_status_for_update")

    if title is not None:
        pr.title = title.strip()

    if description is not None:
        pr.description = description

    await db.flush()
    await db.refresh(pr)
    # 描述改动可能新增/变更 Fixes 引用；已有边保留，不会被静默删掉
    await auto_link_from_description(db, pr, user_id)
    pr = await _reload_for_response(db, pr)

    return build_pr_response(pr)


async def close_pull_request(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    user_id: uuid.UUID
) -> dict:
    """
    关闭 Pull Request

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        user_id: 当前用户ID

    Returns:
        dict: 更新后的 PR 数据
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    # 使用工具函数检查权限（作者或管理员）
    await ensure_author_or_admin(
        db, pr.author_id, user_id, repository_id, "close this pull request"
    )

    if pr.status != "open":
        raise ValidationException(detail=f"Pull request is already {pr.status}", error_code="pr_invalid_status")

    pr.status = "closed"
    await db.flush()
    await db.refresh(pr)
    pr = await _reload_for_response(db, pr)

    try:
        room = await RoomService.get_repository_room(db, repository_id)
        if room:
            closer_result = await db.execute(select(User).filter(User.id == user_id))
            closer = closer_result.scalar_one_or_none()
            await broadcast_pr_closed(
                room_id=room.id, pr_id=pr.id, title=pr.title,
                closer_id=user_id, closer_username=closer.username if closer else "unknown",
            )
    except Exception as e:
        logger.warning("Failed to broadcast PR closed event: %s", e)

    # Dashboard 活动流埋点
    await try_record_activity(
        repository_id=repository_id, actor_id=user_id,
        entity_type="pull_request", entity_id=pr.id,
        action="closed", details=pr.title, db=db,
    )

    return build_pr_response(pr)


# =============================================================================
# 分支保护合并裁决
# =============================================================================

async def has_effective_approval(db: AsyncSession, pr) -> bool:
    """是否存在**有效** approve（自我 approve 无论角色均不计数）"""
    result = await db.execute(
        select(PRReview).where(
            PRReview.pull_request_id == pr.id,
            PRReview.status == "approved",
        )
    )
    for review in result.scalars():
        if review.reviewer_id != pr.author_id:
            return True
    return False


async def evaluate_status_checks(db: AsyncSession, pr) -> bool:
    """
    require_status_checks 统一裁决入口。

    检查来源 = 平台自有的 ``build_status`` 表：push 与 PR merge 都会按
    (repo, branch, commit) 建 pending build，外部 CI runner 通过
    ``PATCH /repositories/{repo_id}/builds/{build_id}`` 回写状态。裁决口径：

    - 取 PR 源分支当前 tip（与 diff/merge 同一解析口径），只看该 commit 的构建；
    - 有构建记录：**全部** success 才算通过（pending/running/failure/error/
      cancelled 一律未通过，任一失败即阻断）；
    - 无构建记录：默认「无 CI 即通过」；``security.strict_status_checks=true``
      时零记录视为未通过（未接入 CI 的仓库在严格模式下不能合并）。

    Raises:
        无：解析源分支失败按「无记录」处理，不会把 PR 卡死在异常上。
    """
    from app.core.config import get_config

    strict = bool(getattr(get_config().security, "strict_status_checks", False))

    try:
        repo_path = await get_repository_path(db, pr.repository_id)
        head_commit = await asyncio.to_thread(
            resolve_ref_commit, repo_path, pr.source_branch
        )
    except Exception as exc:  # 仓库不可读/分支已删 → 按无记录处理
        logger.warning("Status checks: cannot resolve head of %s: %s", pr.source_branch, exc)
        head_commit = None

    if not head_commit:
        return not strict

    result = await db.execute(
        select(BuildStatus.status).where(
            BuildStatus.repo_id == pr.repository_id,
            BuildStatus.commit_sha == head_commit,
        )
    )
    statuses = [row[0] for row in result.all()]
    if not statuses:
        # 零检查记录：默认放行，严格模式视为未通过
        return not strict
    return all(status == "success" for status in statuses)


async def enforce_merge_protection(
    db: AsyncSession,
    pr,
    repository_id: uuid.UUID,
    merger_id: uuid.UUID,
    override: bool = False,
    override_reason: Optional[str] = None,
) -> None:
    """
    合并前置保护裁决

    - 目标分支 ``require_code_review``：至少 1 个**非作者** approve；
    - 目标分支 ``require_status_checks``：``evaluate_status_checks`` 裁决；
    - ``override=True``：admin bypass 通道——仅仓库 owner/admin 或全局 admin 可用，
      跳过上述校验并在 PR 活动流写审计条目（操作者/原因）。

    Raises:
        ValidationException: 保护要求未满足
        AuthorizationException: 无权使用 override
    """
    from app.services.repository.branch_service import check_branch_protection

    try:
        protection = await check_branch_protection(repository_id, pr.target_branch, db)
    except NotFoundException:
        return  # 目标分支无 DB 记录 → 无保护配置

    require_review = bool(protection.get("require_code_review"))
    require_checks = bool(protection.get("require_status_checks"))
    if not require_review and not require_checks:
        return

    if override:
        if not await has_repo_action(db, merger_id, repository_id, Action.REPO_ADMIN):
            raise AuthorizationException(
                detail="Only repository owners/admins can override branch protection",
                error_code="pr_merge_override_forbidden",
            )
        await record_pr_activity(
            pr_id=pr.id,
            actor_id=merger_id,
            action="merge_override",
            details=override_reason or "branch protection overridden (admin bypass)",
            db=db,
        )
        return

    if require_review and not await has_effective_approval(db, pr):
        raise ValidationException(
            detail="Branch protection requires at least one approval (self-approval does not count)",
            error_code="pr_merge_requires_review",
        )

    if require_checks and not await evaluate_status_checks(db, pr):
        raise ValidationException(
            detail="Branch protection requires status checks to pass",
            error_code="pr_merge_status_checks_failed",
        )


async def merge_pull_request(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    merger_id: uuid.UUID,
    merge_method: str = "merge",
    override: bool = False,
    override_reason: Optional[str] = None
) -> dict:
    """
    合并 Pull Request

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        merger_id: 合并者ID
        merge_method: 合并方式（merge/squash/rebase）
        override: 是否走 admin bypass 通道跳过保护分支裁决
        override_reason: bypass 原因（写入 PR 活动流审计）

    Returns:
        dict: 更新后的 PR 数据

    Raises:
        ValidationException: 无法合并
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    if pr.status != "open":
        raise ValidationException(detail=f"Cannot merge {pr.status} pull request", error_code="pr_invalid_status_for_merge")

    # 获取合并者信息
    result = await db.execute(select(User).filter(User.id == merger_id))
    merger = result.scalar_one_or_none()
    if not merger:
        raise NotFoundException(detail="Merger not found", error_code="pr_merger_not_found")

    # 检查合并权限（需要仓库写权限）
    has_permission = await has_repo_action(db, merger_id, repository_id, Action.PR_MERGE)
    if not has_permission:
        raise AuthorizationException(detail="You don't have permission to merge this pull request", error_code="pr_merge_forbidden")

    # 目标分支保护裁决（require_code_review / require_status_checks + admin bypass）
    await enforce_merge_protection(
        db, pr, repository_id, merger_id,
        override=override, override_reason=override_reason,
    )

    # 使用 GitService 进行 Git 操作
    try:
        git_service = await GitService.from_repository_id(db, repository_id)
    except NotFoundException:
        raise NotFoundException(detail="Repository not found on disk", error_code="repository_not_found_on_disk")

    # 检查是否有冲突（合并树计算可能较重，放线程池）
    has_conflicts = await asyncio.to_thread(
        git_service.check_merge_conflicts,
        pr.source_branch,
        pr.target_branch
    )

    if has_conflicts:
        raise ValidationException(
            detail="Merge conflicts detected. Please resolve conflicts before merging."
        , error_code="pr_merge_conflict")

    # 记录合并前 target 分支 tip, 供合并后增量更新搜索索引使用
    pre_merge_target_sha: Optional[str] = None
    try:
        pre_merge_commit = await asyncio.to_thread(git_service.get_branch_commit, pr.target_branch)
        pre_merge_target_sha = str(pre_merge_commit.id) if pre_merge_commit else None
    except Exception:
        pre_merge_target_sha = None

    # 验证合并方式
    if merge_method not in ["merge", "squash", "rebase"]:
        raise ValidationException(detail=f"Invalid merge method: {merge_method}", error_code="pr_invalid_merge_method")

    # 构建合并提交信息
    if merge_method == "squash":
        merge_message = f"{pr.title}\n\n{pr.description or ''}".strip()
    else:
        merge_message = f"Merge pull request #{pr_number}\n\n{pr.title}"
        if pr.description:
            merge_message += f"\n\n{pr.description}"

    # 执行实际合并
    try:
        signature = git_service.create_signature(
            merger.full_name or merger.username,
            merger.email or f"{merger.username}@localhost"
        )

        if merge_method == "merge":
            merged_commit_hash = await asyncio.to_thread(
                git_service.merge_branches,
                pr.source_branch,
                pr.target_branch,
                signature,
                merge_message
            )
        elif merge_method == "squash":
            merged_commit_hash = await asyncio.to_thread(
                git_service.squash_branches,
                pr.source_branch,
                pr.target_branch,
                signature,
                merge_message
            )
        else:  # rebase
            merged_commit_hash = await asyncio.to_thread(
                git_service.rebase_branches,
                pr.source_branch,
                pr.target_branch,
                signature
            )

    except ValidationException:
        raise
    except Exception as e:
        raise ValidationException(detail=f"Merge operation failed: {str(e)}", error_code="pr_merge_failed")

    # 更新 PR 状态
    pr.status = "merged"
    pr.merged_by = merger_id
    pr.merged_commit_hash = merged_commit_hash

    await db.flush()
    await db.refresh(pr)

    # 合并即关闭 "Fixes #N" 关联的 Issue（仅 closes_on_merge 的边）
    closed_issue_numbers: List[str] = []
    try:
        closed_issue_numbers = await close_linked_issues(db, pr, merger_id)
    except Exception as link_err:
        # 关闭失败不应让已经完成的 Git 合并变成 500
        logger.warning("Failed to close linked issues after merge: %s", link_err)

    pr = await _reload_for_response(db, pr)

    # PR 合并后自动创建 CI Build 记录
    try:
        target_commit = git_service.get_branch_commit(pr.target_branch)
        commit_sha = str(target_commit.id) if target_commit else merged_commit_hash
        commit_message = target_commit.message.strip() if target_commit else merge_message

        await BuildService.create_build(
            db=db,
            repo_id=repository_id,
            branch=pr.target_branch,
            commit_sha=commit_sha,
            commit_message=commit_message[:1000] if commit_message else None,
            triggered_by=merger_id,
        )
    except Exception as build_err:
        logger.warning(f"Failed to create CI build after PR merge: {build_err}")

    # PR 合并后增量更新搜索索引 (无法计算变更文件时回退全量重建)
    try:
        from app.models import Repository
        repo_result = await db.execute(
            select(Repository).filter(Repository.id == repository_id)
        )
        repo = repo_result.scalar_one_or_none()
        if repo:
            repo_path = get_repository_storage_path(repo.path)
            changed = await asyncio.to_thread(
                SearchService.diff_changed_files,
                repo_path,
                pre_merge_target_sha,
                merged_commit_hash,
            )
            search_service = SearchService()
            if changed:
                await search_service.update_files(db, repository_id, repo_path, changed)
            else:
                await search_service.rebuild_index(db, repository_id, repo_path)
    except Exception as index_err:
        logger.warning(f"Failed to update search index after PR merge: {index_err}")

    # Dashboard 活动流埋点
    await try_record_activity(
        repository_id=repository_id, actor_id=merger_id,
        entity_type="pull_request", entity_id=pr.id,
        action="merged", details=pr.title, db=db,
    )

    # 站内通知：作者 + 仓库关注者
    await notification_events.notify_pr_merged(
        db,
        repository_id=repository_id,
        pr_id=pr.id,
        pr_number=pr.pr_number,
        pr_title=pr.title,
        author_id=pr.author_id,
        merger_id=merger_id,
        merger_username=merger.username,
    )

    response = build_pr_response(pr)
    if closed_issue_numbers:
        response["closed_issues"] = closed_issue_numbers
    return response


async def create_pr_comment(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    author_id: uuid.UUID,
    content: str,
    file_path: Optional[str] = None,
    line_number: Optional[int] = None,
    commit_hash: Optional[str] = None,
    parent_id: Optional[uuid.UUID] = None
) -> dict:
    """
    创建 PR 评论

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        author_id: 作者ID
        content: 评论内容
        file_path: 文件路径（行级评论）
        line_number: 行号（行级评论）
        commit_hash: 提交哈希（行级评论）
        parent_id: 父评论ID（回复）

    Returns:
        dict: 创建的评论数据
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    if not content or not content.strip():
        raise ValidationException(detail="Comment content is required", error_code="pr_comment_required")

    # 验证父评论
    if parent_id:
        result = await db.execute(select(PRComment).filter(PRComment.id == parent_id))
        parent = result.scalar_one_or_none()
        if not parent or parent.pull_request_id != pr.id:
            raise ValidationException(detail="Invalid parent comment", error_code="pr_invalid_parent_comment")

    comment = PRComment(
        pull_request_id=pr.id,
        author_id=author_id,
        content=content.strip(),
        file_path=file_path,
        line_number=line_number,
        commit_hash=commit_hash,
        parent_id=parent_id
    )

    db.add(comment)
    await db.flush()
    await db.refresh(comment)

    commenter = (
        await db.execute(select(User).filter(User.id == author_id))
    ).scalar_one_or_none()
    commenter_username = commenter.username if commenter else "unknown"

    try:
        room = await RoomService.get_repository_room(db, repository_id)
        if room:
            await broadcast_pr_comment_added(
                room_id=room.id, pr_id=pr.id, comment_id=comment.id,
                commenter_id=author_id, commenter_username=commenter_username,
                content=content,
            )
    except Exception as e:
        logger.warning("Failed to broadcast PR comment event: %s", e)

    # 站内通知：PR 作者 / 父评论作者 / 正文里 @ 到的人
    parent_author_id = None
    if parent_id:
        parent_row = (
            await db.execute(select(PRComment.author_id).filter(PRComment.id == parent_id))
        ).scalar_one_or_none()
        parent_author_id = parent_row

    await notification_events.notify_pr_comment(
        db,
        repository_id=repository_id,
        pr_id=pr.id,
        pr_number=pr.pr_number,
        pr_title=pr.title,
        author_id=pr.author_id,
        commenter_id=author_id,
        commenter_username=commenter_username,
        content=content,
        parent_author_id=parent_author_id,
    )
    # @提及单独一条：偏好表里它是独立开关，语义也是「有人在找你」
    await notification_events.notify_mentions(
        db,
        repository_id=repository_id,
        content=content,
        actor_id=author_id,
        actor_username=commenter_username,
        target_type="pull_request",
        target_id=pr.id,
        label=f"PR #{pr.pr_number}",
    )

    return build_pr_comment_response(comment)


async def create_pr_review(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    reviewer_id: uuid.UUID,
    status: str,
    comment: Optional[str] = None
) -> dict:
    """
    创建 PR 审查

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        reviewer_id: 审查者ID
        status: 审查状态（approved/changes_requested）
        comment: 审查意见

    Returns:
        dict: 创建的审查数据
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    if status not in ["approved", "changes_requested"]:
        raise ValidationException(detail="Invalid review status", error_code="pr_invalid_review_status")

    # 自我 approve 禁止（无论角色）：PR 作者不得批准自己的 PR
    if status == "approved" and pr.author_id == reviewer_id:
        raise ValidationException(
            detail="Cannot approve your own pull request",
            error_code="pr_self_approve_forbidden",
        )

    # 检查是否已存在审查记录
    result = await db.execute(
        select(PRReview).filter(
            PRReview.pull_request_id == pr.id,
            PRReview.reviewer_id == reviewer_id
        )
    )
    existing_review = result.scalar_one_or_none()

    is_new = existing_review is None

    if existing_review:
        # reviewed_at 记录「结论落定」的时刻：仅首次结论、或结论本身被改变时刷新。
        # 只补/改意见文本不应把时间推到编辑时刻。
        if existing_review.reviewed_at is None or existing_review.status != status:
            existing_review.reviewed_at = datetime.now(timezone.utc)
        existing_review.status = status
        existing_review.comment = comment
        await db.flush()
        await db.refresh(existing_review)
        review_obj = existing_review
    else:
        review = PRReview(
            pull_request_id=pr.id,
            reviewer_id=reviewer_id,
            status=status,
            comment=comment,
            reviewed_at=datetime.now(timezone.utc),
        )
        db.add(review)
        await db.flush()
        await db.refresh(review)
        review_obj = review

    reviewer = (
        await db.execute(select(User).filter(User.id == reviewer_id))
    ).scalar_one_or_none()
    reviewer_username = reviewer.username if reviewer else "unknown"

    try:
        room = await RoomService.get_repository_room(db, repository_id)
        if room:
            await broadcast_pr_review_submitted(
                room_id=room.id, pr_id=pr.id, review_id=review_obj.id,
                reviewer_id=reviewer_id, reviewer_username=reviewer_username,
                state=status,
            )
    except Exception as e:
        logger.warning("Failed to broadcast PR review event: %s", e)

    # 站内通知：只发给 PR 作者（评审是冲着他来的）
    await notification_events.notify_pr_review_submitted(
        db,
        repository_id=repository_id,
        pr_id=pr.id,
        pr_number=pr.pr_number,
        pr_title=pr.title,
        author_id=pr.author_id,
        reviewer_id=reviewer_id,
        reviewer_username=reviewer_username,
        state=status,
    )
    # 评审意见里 @ 到的人也要收到提及通知
    if comment:
        await notification_events.notify_mentions(
            db,
            repository_id=repository_id,
            content=comment,
            actor_id=reviewer_id,
            actor_username=reviewer_username,
            target_type="pull_request",
            target_id=pr.id,
            label=f"PR #{pr.pr_number}",
        )

    return build_pr_review_response(review_obj)


async def list_pr_comments(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str
) -> List[dict]:
    """
    获取 PR 评论列表

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号

    Returns:
        list: 评论列表
    """
    # 使用工具函数获取 PR，不存在则抛出 404
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    # 使用 joinedload 预加载作者信息，避免 N+1 查询
    result = await db.execute(
        select(PRComment)
        .filter(PRComment.pull_request_id == pr.id)
        .options(joinedload(PRComment.author))
        .order_by(PRComment.created_at.asc())
    )
    comments = result.scalars().all()

    return [build_pr_comment_response(c) for c in comments]


# =============================================================================
# PR Diff 相关功能
# =============================================================================

async def get_pr_diff(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str
) -> dict:
    """
    获取 PR 的 diff 内容

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号

    Returns:
        dict: 包含 diff 内容、文件列表、统计信息

    Raises:
        NotFoundException: PR 不存在
        ValidationException: 获取 diff 失败
    """
    from app.utils.git_utils import get_pr_diff as _get_pr_diff
    from app.utils.git_utils import get_pr_files, get_pr_stats, resolve_ref_commit

    # 获取 PR
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    # 获取仓库路径
    from app.utils.git_utils import get_repository_path
    repo_path = await get_repository_path(db, repository_id)

    # PR 无 base/head 提交快照列，按目标/源分支当前 tip 解析
    try:
        base_commit = await asyncio.to_thread(resolve_ref_commit, repo_path, pr.target_branch)
        head_commit = await asyncio.to_thread(resolve_ref_commit, repo_path, pr.source_branch)
    except Exception as e:
        raise ValidationException(detail=f"Failed to get PR diff: {str(e)}", error_code="pr_diff_failed")

    if not base_commit:
        raise ValidationException(
            detail=f"Base branch not found: {pr.target_branch}",
            error_code="pr_base_branch_not_found",
        )
    if not head_commit:
        raise ValidationException(
            detail=f"Source branch not found: {pr.source_branch}",
            error_code="pr_source_branch_not_found",
        )

    try:
        # 获取 diff 内容
        diff_content = await asyncio.to_thread(
            _get_pr_diff,
            repo_path,
            base_commit,
            head_commit
        )

        # 获取文件列表
        files = await asyncio.to_thread(
            get_pr_files,
            repo_path,
            base_commit,
            head_commit
        )

        # 获取统计信息
        stats = await asyncio.to_thread(
            get_pr_stats,
            repo_path,
            base_commit,
            head_commit
        )

        return {
            "diff": diff_content,
            "files": files,
            "stats": stats,
            "base_commit": base_commit,
            "head_commit": head_commit
        }

    except Exception as e:
        raise ValidationException(detail=f"Failed to get PR diff: {str(e)}", error_code="pr_diff_failed")


async def get_pr_file_diff(
    db: AsyncSession,
    repository_id: uuid.UUID,
    pr_number: str,
    file_path: str
) -> dict:
    """
    获取 PR 中单个文件的 diff 内容

    Args:
        db: 异步数据库会话
        repository_id: 仓库ID
        pr_number: PR 编号
        file_path: 文件路径

    Returns:
        dict: 包含文件 diff 内容

    Raises:
        NotFoundException: PR 不存在
        ValidationException: 获取 diff 失败
    """
    from app.utils.git_utils import get_file_diff, resolve_ref_commit

    # 获取 PR
    pr = await get_pull_request_or_404(db, repository_id, pr_number)

    # 获取仓库路径
    from app.utils.git_utils import get_repository_path
    repo_path = await get_repository_path(db, repository_id)

    # PR 无 base/head 提交快照列，按目标/源分支当前 tip 解析
    try:
        base_commit = await asyncio.to_thread(resolve_ref_commit, repo_path, pr.target_branch)
        head_commit = await asyncio.to_thread(resolve_ref_commit, repo_path, pr.source_branch)
    except Exception as e:
        raise ValidationException(detail=f"Failed to get file diff: {str(e)}", error_code="pr_file_diff_failed")

    if not base_commit:
        raise ValidationException(
            detail=f"Base branch not found: {pr.target_branch}",
            error_code="pr_base_branch_not_found",
        )
    if not head_commit:
        raise ValidationException(
            detail=f"Source branch not found: {pr.source_branch}",
            error_code="pr_source_branch_not_found",
        )

    try:
        # 获取文件 diff
        diff_content = await asyncio.to_thread(
            get_file_diff,
            repo_path,
            base_commit,
            head_commit,
            file_path
        )

        return {
            "file_path": file_path,
            "diff": diff_content,
            "base_commit": base_commit,
            "head_commit": head_commit
        }

    except Exception as e:
        raise ValidationException(detail=f"Failed to get file diff: {str(e)}", error_code="pr_file_diff_failed")
