"""
认证控制器层

处理用户认证相关的 HTTP 请求，包括登录、登出、Token 刷新等
"""
from typing import Optional
import uuid

from fastapi import APIRouter, Depends, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, security
from app.api.prefixes import get_route_prefix
from app.models.async_db import get_async_db
from app.models.user import User
from app.services.auth.user_service import login_user as service_login_user
from app.services.auth import device_service, email_token_service, token_service

# 创建路由实例
router = APIRouter(prefix=get_route_prefix("auth"), tags=["auth"])


class LoginRequest(BaseModel):
    """登录请求体"""
    username: str = Field(..., description="用户名")
    password: str = Field(..., description="密码")
    device_id: Optional[str] = Field(
        None, max_length=64, description="客户端持久化的设备标识；缺省时不登记设备"
    )
    device_name: Optional[str] = Field(
        None, max_length=128, description="用户可辨认的设备名，如 Kustos Desktop (macOS)"
    )
    platform: Optional[str] = Field(
        None, max_length=32, description="客户端平台标识，桌面端传 desktop"
    )


class RefreshTokenRequest(BaseModel):
    """刷新令牌请求体"""
    refresh_token: str = Field(..., description="刷新令牌")


class LogoutRequest(BaseModel):
    """登出请求体"""
    refresh_token: Optional[str] = Field(None, description="可选的刷新令牌，一并撤销")


class LoginResponse(BaseModel):
    """登录成功响应"""
    id: uuid.UUID
    username: str
    email: str
    full_name: Optional[str] = None
    is_active: bool
    is_admin: bool
    token: str = Field(..., description="访问令牌")
    refresh_token: str = Field(..., description="刷新令牌")


class TokenPairResponse(BaseModel):
    """刷新令牌换发结果"""
    access_token: str
    refresh_token: str
    token_type: str


class DeviceInfo(BaseModel):
    """一台已登录设备"""
    id: str
    device_name: str
    device_id: str
    platform: Optional[str] = None
    last_ip: Optional[str] = None
    last_seen_at: Optional[str] = None
    created_at: Optional[str] = None
    revoked: bool


class DeviceListResponse(BaseModel):
    """登录设备列表，最近活跃在前"""
    sessions: list[DeviceInfo]


class EmailRequest(BaseModel):
    """按邮箱发起邮件流程的请求体"""
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    """用邮件令牌重置密码"""
    token: str = Field(..., description="邮件中的一次性验证码")
    new_password: str = Field(..., min_length=6, max_length=128, description="新密码")


class VerifyEmailRequest(BaseModel):
    """验证邮箱"""
    token: str = Field(..., description="邮件中的一次性验证码")


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED)
async def forgot_password(
    data: EmailRequest,
    db: AsyncSession = Depends(get_async_db),
):
    """自助找回密码：向注册邮箱发送一次性重置链接（不泄露注册状态）。"""
    return await email_token_service.request_password_reset(db, data.email)


@router.post("/reset-password")
async def reset_password(
    data: ResetPasswordRequest,
    db: AsyncSession = Depends(get_async_db),
):
    """用邮件中的验证码设置新密码；验证码一次性、一小时内有效。"""
    return await email_token_service.reset_password(db, data.token, data.new_password)


@router.post("/verify-email")
async def verify_email(
    data: VerifyEmailRequest,
    db: AsyncSession = Depends(get_async_db),
):
    """用邮件中的验证码完成邮箱验证。

    若实例开启了「邮箱验证前置」（registration.require_email_verification），
    验证成功后立即激活账号；默认关闭时仅消费令牌，不改变 is_active。
    """
    from app.core.config import get_config_value

    user = await email_token_service.verify_email(db, data.token)
    if get_config_value("registration", "require_email_verification", False):
        if not user.is_active:
            user.is_active = True
            await db.flush()
    return {"success": True}


@router.post("/resend-verification", status_code=status.HTTP_202_ACCEPTED)
async def resend_verification(
    data: EmailRequest,
    db: AsyncSession = Depends(get_async_db),
):
    """重发注册验证邮件（未收到邮件时的兜底入口）。"""
    return await email_token_service.request_verification(db, data.email)


@router.post("/login")
async def login(
    request: Request,
    credentials: LoginRequest,
    db: AsyncSession = Depends(get_async_db)
):
    """
    用户登录

    Args:
        request: HTTP请求对象（用于速率限制与来源 IP）
        credentials: 登录凭据（用户名和密码；可选设备标识）
        db: 数据库会话

    Returns:
        dict: 登录成功信息和用户数据，包含访问令牌

    Raises:
        ValidationException: 请求参数不完整时抛出422异常
        AuthenticationException: 用户名或密码错误时抛出401异常

    Example:
        ```json
        {
            "username": "admin",
            "password": "password123",
            "device_id": "6f1c...",
            "device_name": "Kustos Desktop (macOS)",
            "platform": "desktop"
        }
        ```
    """
    return await service_login_user(
        credentials.model_dump(), db, ip=request.client.host if request.client else None
    )


@router.post("/refresh")
async def refresh_token(
    body: RefreshTokenRequest,
    request: Request,
    db: AsyncSession = Depends(get_async_db)
):
    """
    刷新访问令牌（带轮换与重用检测）

    旧 refresh 换发新对后被标记已轮换；宽限期内重放放行（多标签页
    竞态），超宽限重放触发 family 吊销——详见
    ``token_service.refresh_access_token``。

    Args:
        body: 刷新令牌请求
        request: HTTP请求对象（用于来源 IP）
        db: 数据库会话

    Returns:
        dict: 新的访问令牌和刷新令牌

    Raises:
        AuthenticationException: 令牌无效/已撤销/重用，或用户不存在/未激活（401）

    Example:
        ```json
        {
            "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
        }
        ```

    Response:
        ```json
        {
            "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
            "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
            "token_type": "bearer"
        }
        ```
    """
    return await token_service.refresh_access_token(
        body.refresh_token, db, ip=request.client.host if request.client else None
    )


@router.post("/logout")
async def logout(
    body: Optional[LogoutRequest] = None,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_async_db),
):
    """
    登出：将当前访问令牌（及可选刷新令牌）加入撤销黑名单，立即失效；
    并吊销整个 refresh family——同一次登录会话派生的全部
    refresh 换链（含已轮换出去、其它标签页持有的）一并失效。

    Args:
        body: 可选请求体，携带 refresh_token 时一并撤销
        credentials: Authorization 头中的访问令牌
        current_user: 当前认证用户
        db: 数据库会话

    Returns:
        dict: {"success": True, "access_revoked": bool, "refresh_revoked": bool,
               "family_revoked": bool}
    """
    access_revoked = False
    refresh_revoked = False
    family_revoked = False

    if credentials and credentials.credentials:
        access_revoked = await token_service.revoke_token(
            db, credentials.credentials, token_type="access", revoked_by=current_user.id
        )
        # family 从访问令牌 claim 取（登录签发时生成，同会话全链共享）
        access_data = token_service.verify_token(credentials.credentials, token_type="access")
        if access_data and access_data.family_id:
            family_revoked = await token_service.revoke_family(
                db, access_data.family_id, revoked_by=current_user.id
            )

    if body and body.refresh_token:
        refresh_revoked = await token_service.revoke_token(
            db, body.refresh_token, token_type="refresh", revoked_by=current_user.id
        )
        if not family_revoked:
            refresh_data = token_service.verify_token(body.refresh_token, token_type="refresh")
            if refresh_data and refresh_data.family_id:
                family_revoked = await token_service.revoke_family(
                    db, refresh_data.family_id, revoked_by=current_user.id
                )

    return {
        "success": True,
        "access_revoked": access_revoked,
        "refresh_revoked": refresh_revoked,
        "family_revoked": family_revoked,
    }


@router.get("/sessions", response_model=DeviceListResponse)
async def list_login_sessions(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_async_db),
):
    """
    列出当前用户的登录设备（已登录会话）

    Returns:
        dict: ``{"sessions": [...]}``，最近活跃在前；不含内部吊销标识
    """
    return {"sessions": await device_service.list_devices(db, current_user.id)}


@router.delete("/sessions/{device_pk}", status_code=204)
async def revoke_login_session(
    device_pk: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_async_db),
) -> None:
    """
    吊销一台登录设备：其 refresh 家族立即失效，access token 随之失效

    Args:
        device_pk: 设备记录 ID（来自 ``GET /auth/sessions``）
        current_user: 当前认证用户（只能吊销自己的设备）
        db: 数据库会话

    Raises:
        NotFoundException: 设备不存在或不属于当前用户（404）
    """
    info = await device_service.revoke_device(db, current_user.id, device_pk)
    if info["family_id"]:
        await token_service.revoke_family(
            db, info["family_id"], revoked_by=current_user.id
        )
    await db.commit()
    return None
