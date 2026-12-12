"""
用户控制器层

处理与用户相关的HTTP请求，调用服务层方法并返回响应
"""
from fastapi import APIRouter, Depends, Request, UploadFile, File
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, EmailStr
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Optional
from urllib.parse import urlparse
import hashlib
import logging
import os
import uuid

import httpx

from app.api.guards import _is_trusted_proxy as _is_trusted_peer
from app.api.prefixes import get_route_prefix
from app.models.async_db import get_async_db
from app.models.user import User
from app.api.deps import get_current_user, get_current_admin_user
from app.core.config import get_config_value
from app.core.exception import RateLimitException, ValidationException
from app.utils.redis_client import get_redis, key as redis_key
from app.services.auth import email_token_service
from app.services.auth.user_service import (
    get_users as service_get_users,
    get_user_by_id as service_get_user_by_id,
    create_user as service_create_user,
    update_user as service_update_user,
    delete_user as service_delete_user,
    change_password as service_change_password,
    admin_reset_password as service_admin_reset_password,
    update_user_avatar as service_update_user_avatar,
    get_user_avatar as service_get_user_avatar,
    user_to_dict,
)
from app.services.collaboration.dashboard_service import (
    get_user_dashboard as service_get_user_dashboard,
    list_review_requests_for_user as service_list_review_requests_for_user,
    list_recent_builds_for_user as service_list_recent_builds_for_user,
    list_top_contributors_for_user as service_list_top_contributors_for_user,
)
from app.services.collaboration.pull_request_service import list_pull_requests_for_user as service_list_pull_requests_for_user
from app.services.collaboration.issue_service import list_issues_for_user as service_list_issues_for_user
from app.services.repository.activity_service import list_activities as service_list_activities
from app.services.repository.repository_service import get_accessible_repository_ids
import uuid

# 创建路由实例
router = APIRouter(prefix=get_route_prefix("users"), tags=["users"])

logger = logging.getLogger(__name__)

# 注册限流/CAPTCHA/邮箱验证前置的可配置项（安全修复 C）。
# 通过 get_config_value("registration", ...) 读取，配置中心未就绪或字段缺失时
# 用这里的默认值；CAPTCHA 的回调 URL/密钥另可由环境变量提供（见下）。
_REGISTRATION_DEFAULTS: dict[str, Any] = {
    "rate_limit_enabled": True,
    "rate_limit_count": 5,          # 每窗口每 IP 最多注册次数
    "rate_limit_window_seconds": 60,
    "rate_limit_burst": 2,          # 超限后附加锁定窗口数（Retry-After 按锁定秒数）
    "captcha_enabled": False,       # 默认关：未部署验证服务时不能阻断正常注册
    "captcha_field": "captcha_token",
    "require_email_verification": False,  # 默认关：避免改变现有注册可用性
}


def _registration_setting(key: str) -> Any:
    return get_config_value("registration", key, _REGISTRATION_DEFAULTS[key])


def _client_ip(request: Request) -> str:
    """取真实访客 IP，供按 IP 限流/CAPTCHA 使用。

    生产网关的 realip 模块把 CF-Connecting-IP 覆盖到 $remote_addr，再写入
    X-Real-IP；后端 uvicorn 带 --proxy-headers 且 peer 是网关容器时，
    request.client.host 会是网关地址，必须改取 X-Real-IP。沿用 guards 模块
    的可信代理判定（仅回环或可解析的 gateway 容器可信），绝不读可被伪造的
    X-Forwarded-For 首段；直连（dev/测试）回退 ASGI client host。
    """
    if not request.client:
        return "unknown"
    peer = (request.client.host or "").strip()
    xrip = (request.headers.get("x-real-ip") or "").strip()
    ip = xrip if (xrip and _is_trusted_peer(peer)) else peer
    if not ip:
        return "unknown"
    # 防 Redis key 注入（IPv6/普通地址只含十六进制、点、冒号）
    return ip[:64]


async def _enforce_registration_rate_limit(request: Request) -> None:
    """按 IP 的固定窗口注册限流（安全修复 C）。

    Redis 故障时 fail-open：注册是自助入口，不能因为缓存不可用而整体拒绝；
    仅打告警日志，由运维侧监控 redis 可用性。
    """
    if not _registration_setting("rate_limit_enabled"):
        return
    try:
        count = max(1, int(_registration_setting("rate_limit_count")))
        window = max(1, int(_registration_setting("rate_limit_window_seconds")))
        lock_seconds = window * max(1, int(_registration_setting("rate_limit_burst")))
    except (TypeError, ValueError):
        count, window, lock_seconds = (
            _REGISTRATION_DEFAULTS["rate_limit_count"],
            _REGISTRATION_DEFAULTS["rate_limit_window_seconds"],
            _REGISTRATION_DEFAULTS["rate_limit_window_seconds"]
            * _REGISTRATION_DEFAULTS["rate_limit_burst"],
        )

    redis = await get_redis()
    if redis is None:
        logger.warning("注册限流跳过：Redis 不可用（fail-open）")
        return
    try:
        k = redis_key("register", "ip", hashlib.sha256(_client_ip(request).encode()).hexdigest()[:32])
        # 不用 pipeline.execute()：控制器层的 AST 检查会把任意 .execute() 误判为
        # 直连 SQL。逐步调用语义等价，且 expire(nx=True) 仍只首次设置窗口。
        current = int(await redis.incr(k) or 0)
        await redis.expire(k, window, nx=True)
        if current > count:
            raise RateLimitException(
                detail="注册请求过于频繁，请稍后再试",
                error_code="register_rate_limited",
                retry_after=lock_seconds,
            )
    except RateLimitException:
        raise
    except Exception as exc:  # noqa: BLE001 — Redis 故障不阻断注册
        logger.warning("注册限流失败，放行本次请求：%s", type(exc).__name__)
        return


async def _enforce_captcha(request: Request, user_data: "UserCreateRequest") -> None:
    """可选 CAPTCHA 钩子（默认关闭）。

    KUSTOS_REGISTRATION_CAPTCHA_URL 配好后，请求体 captcha_token 字段会被
    POST 到该 URL（JSON: token / remoteip / purpose）。回调返回 JSON
    ``{"success": true}``（或 ``{"ok": true}``）才放行；网络/配置异常一律
    拒绝注册（fail-closed），避免在开启验证码后绕过。
    """
    if not _registration_setting("captcha_enabled"):
        return
    url = (
        os.environ.get("KUSTOS_REGISTRATION_CAPTCHA_URL", "")
        or os.environ.get("KUSTOS_SECURITY_REGISTRATION_CAPTCHA_URL", "")
    ).strip()
    if not url:
        raise ValidationException(detail="注册验证码未配置", error_code="captcha_not_configured")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValidationException(detail="注册验证码地址不合法", error_code="captcha_bad_url")
    field = str(_registration_setting("captcha_field") or "captcha_token")
    token = getattr(user_data, field, None)
    if not token:
        raise ValidationException(detail="请完成验证码", error_code="captcha_required")
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.post(
                url,
                json={"token": token, "remoteip": _client_ip(request), "purpose": "register"},
            )
        payload = resp.json() if resp.status_code == 200 else {}
        ok = bool(payload.get("success") or payload.get("ok"))
    except Exception as exc:  # noqa: BLE001 — 验证服务不可用时拒绝，避免绕过
        logger.warning("注册验证码校验失败：%s", type(exc).__name__)
        ok = False
    if not ok:
        raise ValidationException(detail="验证码校验失败", error_code="captcha_failed")


class UserCreateRequest(BaseModel):
    """创建用户请求体"""
    username: str = Field(..., min_length=3, max_length=50, description="用户名")
    email: EmailStr = Field(..., description="邮箱地址")
    password: str = Field(..., min_length=6, max_length=128, description="密码")
    full_name: Optional[str] = Field(None, max_length=100, description="全名")
    is_active: bool = Field(default=True, description="是否激活（可配置为邮箱验证前置后置 False）")
    captcha_token: Optional[str] = Field(
        default=None, description="可选 CAPTCHA 令牌（KUSTOS_REGISTRATION_CAPTCHA_URL 启用时用）"
    )
    # is_admin 不由注册接口设置；管理员角色通过 KUSTOS_ADMIN_* 环境变量引导，
    # 或由现有管理员通过 PUT /users/{user_id} 的 is_admin 字段授予


class UserUpdateRequest(BaseModel):
    """更新用户请求体"""
    username: Optional[str] = Field(None, min_length=3, max_length=50, description="用户名")
    email: Optional[EmailStr] = Field(None, description="邮箱地址")
    full_name: Optional[str] = Field(None, max_length=100, description="全名")
    is_active: Optional[bool] = Field(None, description="是否激活")
    is_admin: Optional[bool] = Field(None, description="是否管理员（仅管理员可设置）")


class AdminResetPasswordRequest(BaseModel):
    """管理员重置用户密码请求体"""
    new_password: str = Field(..., min_length=6, max_length=128, description="新密码")


class ChangePasswordRequest(BaseModel):
    """修改密码请求体"""
    old_password: str = Field(..., min_length=1, description="旧密码")
    new_password: str = Field(..., min_length=6, max_length=128, description="新密码")


@router.get("", summary="获取所有用户")
async def get_users(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取所有用户（需要认证）

    Args:
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        list[User]: 用户列表
    """
    return await service_get_users(db)


@router.get("/me", summary="获取当前用户信息")
async def get_current_user_info(
    current_user: User = Depends(get_current_user)
):
    """
    获取当前登录用户信息

    Args:
        current_user: 当前认证用户

    Returns:
        User: 当前用户信息（user_to_dict 序列化，排除 password 等敏感字段）
    """
    return user_to_dict(current_user)


@router.get("/me/dashboard", summary="获取当前用户 Dashboard")
async def get_current_user_dashboard(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取当前登录用户的 Dashboard 聚合数据

    Args:
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: Dashboard 数据
    """
    return await service_get_user_dashboard(db, current_user.id)


@router.get("/me/pull-requests", summary="获取当前用户的跨仓库 PR 列表")
async def get_current_user_pull_requests(
    status: Optional[str] = None,
    page: int = 1,
    limit: int = 20,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取当前登录用户相关的跨仓库 Pull Request 列表

    Args:
        status: 状态筛选（open/merged/closed）
        page: 页码
        limit: 每页数量
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: 分页 PR 列表
    """
    return await service_list_pull_requests_for_user(
        db, current_user.id, status=status, page=page, limit=limit
    )


@router.get("/me/issues", summary="获取当前用户的跨仓库 Issue 列表")
async def get_current_user_issues(
    status: Optional[str] = None,
    page: int = 1,
    limit: int = 20,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取当前登录用户相关的跨仓库 Issue 列表

    Args:
        status: 状态筛选（open/closed）
        page: 页码
        limit: 每页数量
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: 分页 Issue 列表
    """
    return await service_list_issues_for_user(
        db, current_user.id, status=status, page=page, limit=limit
    )


@router.get("/me/review-requests", summary="获取待当前用户审阅的 PR 列表")
async def get_current_user_review_requests(
    limit: int = 10,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取待当前用户审阅的开放 PR 列表（dashboard 卡片数据源）

    Args:
        limit: 返回条数
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        list: PR 摘要列表
    """
    return await service_list_review_requests_for_user(db, current_user.id, limit=limit)


@router.get("/me/activity", summary="获取当前用户可访问仓库的跨仓库动态流")
async def list_current_user_activity(
    entity_type: Optional[str] = None,
    page: int = 1,
    limit: int = 20,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
) -> dict[str, Any]:
    """
    获取跨仓库活动流（Inbox 的"动态"分段数据源）

    范围限当前用户可访问的仓库（公开仓 + 自有 + 在任成员），不提供按
    repo_id 越权查询的入口。

    Args:
        entity_type: 实体类型过滤（pull_request / issue / …）
        page: 页码
        limit: 每页数量
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: 分页结果
    """
    repository_ids = await get_accessible_repository_ids(db, current_user.id)
    return await service_list_activities(
        None, db,
        entity_type=entity_type, page=page, limit=limit,
        repository_ids=repository_ids,
    )


@router.get("/me/builds", summary="获取当前用户可访问仓库的最近构建")
async def get_current_user_builds(
    limit: int = 10,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取当前用户可访问仓库的最近构建记录（dashboard 卡片数据源）

    Args:
        limit: 返回条数
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        list: 构建记录列表
    """
    return await service_list_recent_builds_for_user(db, current_user.id, limit=limit)


@router.get("/me/contributors", summary="获取近 N 天贡献者排行")
async def get_current_user_contributors(
    days: int = 30,
    limit: int = 8,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    获取近 N 天可访问仓库的贡献者排行（dashboard 卡片数据源）

    Args:
        days: 统计窗口天数
        limit: 返回条数
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        list: 贡献者列表（用户名 + 活动数）
    """
    return await service_list_top_contributors_for_user(
        db, current_user.id, days=days, limit=limit
    )


@router.post("/me/password", summary="修改当前用户密码")
async def change_current_user_password(
    data: ChangePasswordRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    修改当前登录用户的密码

    Args:
        data: 密码修改数据
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: 操作成功消息
    """
    return await service_change_password(
        current_user, data.old_password, data.new_password, db
    )


@router.post("/me/avatar", summary="上传当前用户头像")
async def upload_current_user_avatar(
    file: UploadFile = File(..., description="头像图片文件（JPEG/PNG/GIF/WebP，最大5MB）"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    上传当前登录用户的头像

    Args:
        file: 头像图片文件
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        dict: 更新后的用户信息，包含 avatar_url

    Raises:
        ValidationException: 文件格式或大小不符合要求
    """
    file_data = await file.read()
    return await service_update_user_avatar(
        user=current_user,
        filename=file.filename or "avatar",
        content_type=file.content_type or "",
        file_data=file_data,
        db=db,
    )


@router.get("/{user_id}/avatar", summary="获取用户头像")
async def get_user_avatar_file(
    user_id: uuid.UUID
):
    """
    获取用户头像文件

    Args:
        user_id: 用户ID

    Returns:
        FileResponse: 头像图片文件

    Raises:
        NotFoundException: 头像不存在
    """
    file_path, content_type = await service_get_user_avatar(user_id)
    return FileResponse(path=str(file_path), media_type=content_type)


@router.get("/{user_id}", summary="根据ID获取用户")
async def get_user(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    根据ID获取用户（需要认证）

    Args:
        user_id: 用户ID
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        User: 用户信息

    Raises:
        NotFoundException: 用户不存在时抛出404异常
    """
    return await service_get_user_by_id(user_id, db)


@router.post("", summary="创建新用户")
async def create_user(
    request: Request,
    user_data: UserCreateRequest,
    db: AsyncSession = Depends(get_async_db)
):
    """
    创建新用户（**自助注册入口**，决策确认为有意开放）

    无认证属设计而非缺陷：这是注册端点（wiki 05 口径），用户由此自助开户。
    因此「全站可注册」是仓库可见性/权限口径的前置假设——公开仓的读与
    参与型写（issue/PR/评论）以「已认证」为门槛，注册即获得该门槛。

    安全修复 C：入口增加按 IP 限流（Redis 固定窗口，默认 5 次/分钟），
    可选 CAPTCHA 钩子与邮箱验证前置；后两者默认关闭，避免破坏现有注册流程。
    IP 取自网关 realip 还原后的 request.client.host（仅可信本机 peer），不信任请求体或 XFF 首段自称的 IP。

    Args:
        request: 原始请求（取客户端 IP 做限流）
        user_data: 用户创建数据，包含用户名、邮箱、密码等
        db: 数据库会话

    Returns:
        User: 创建的用户信息

    Raises:
        ConflictException: 用户名或邮箱已存在时抛出409异常
        ValidationException: 请求参数无效时抛出422异常
        RateLimitException: 同 IP 注册超过频率上限时抛出429异常
    """
    await _enforce_registration_rate_limit(request)
    await _enforce_captcha(request, user_data)

    payload = user_data.model_dump()
    # 邮箱验证前置（可选）：注册出来的账号先置 is_active=False，
    # 用户通过 /api/v1/auth/verify-email 消费验证码后由该端点激活。
    # 没有 SMTP 时发码会静默失败，账号将永久锁死；此时强制保持 active，保证
    # 「验证前置」配置不会把正常注册入口搞坏（部署者应先配好 SMTP 再开启）。
    if _registration_setting("require_email_verification"):
        smtp_host = str(get_config_value("smtp", "host", "") or "").strip()
        if smtp_host:
            payload["is_active"] = False
        else:
            logger.error(
                "注册要求邮箱验证但未配置 SMTP host，本次注册保持账号 active"
            )
    captcha_token = payload.pop("captcha_token", None)
    del captcha_token  # 绝不把验证码令牌传给服务层/日志

    created = await service_create_user(payload, db)
    await email_token_service.request_verification(db, created["email"])
    return created


@router.post("/{user_id}/password", summary="管理员重置用户密码")
async def admin_reset_user_password(
    user_id: uuid.UUID,
    data: AdminResetPasswordRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_admin_user)
):
    """
    管理员重置指定用户的密码（不需要旧密码）

    Args:
        user_id: 用户ID
        data: 新密码
        db: 数据库会话
        current_user: 当前认证管理员用户

    Returns:
        dict: 重置成功消息

    Raises:
        AuthorizationException: 非管理员时抛出403异常
        NotFoundException: 用户不存在时抛出404异常
    """
    return await service_admin_reset_password(user_id, data.new_password, db, current_user)


@router.put("/{user_id}")
async def update_user(
    request: Request,
    user_id: uuid.UUID,
    user_data: UserUpdateRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user)
):
    """
    更新用户信息（需要认证）

    权限规则：
    - 普通用户只能更新自己的信息
    - 管理员可以更新任何用户的信息

    Args:
        request: HTTP请求对象（用于速率限制）
        user_id: 用户ID
        user_data: 更新的用户数据
        db: 数据库会话
        current_user: 当前认证用户

    Returns:
        User: 更新后的用户信息

    Raises:
        NotFoundException: 用户不存在时抛出404异常
        AuthorizationException: 无权限时抛出403异常
    """
    return await service_update_user(user_id, user_data.model_dump(exclude_unset=True), db, current_user)


@router.delete("/{user_id}")
async def delete_user(
    request: Request,
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_admin_user)
):
    """
    停用用户（需要管理员权限）

    账号不会被物理删除：用户是 PR / Issue / 评审 / 活动的作者，硬删会摧毁
    他人可见的历史，且 users.id 被大量 NOT NULL 外键引用。该接口等价于把
    ``is_active`` 置为 False，停用后无法登录、已签发令牌立即失效。

    Args:
        request: HTTP请求对象（用于速率限制）
        user_id: 用户ID
        db: 数据库会话
        current_user: 当前认证管理员用户

    Returns:
        dict: 停用成功消息

    Raises:
        NotFoundException: 用户不存在时抛出404异常
        AuthorizationException: 非管理员时抛出403异常
    """
    return await service_delete_user(user_id, db)
