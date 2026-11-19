"""
错误处理路由

提供统一的错误信息获取接口，支持根据配置输出不同详细程度的错误信息
"""
from fastapi import APIRouter, Query, Request, Depends
from fastapi.responses import JSONResponse
from typing import Optional
import uuid
from pydantic import BaseModel

from app.core.config import get_config
from app.core.constants import (
    AUDIT_DEFAULT_LOOKBACK_DAYS,
    AUDIT_MAX_LOOKBACK_DAYS,
    AUDIT_MAX_PAGE_SIZE,
)
from app.api.deps import get_current_user, get_current_admin_user
from app.api.prefixes import get_route_prefix
from app.models.user import User

# 创建路由实例
router = APIRouter(prefix=get_route_prefix("error"), tags=["errors"])


class ErrorInfoResponse(BaseModel):
    """错误信息响应模型"""
    code: int
    message: str
    type: str
    details: Optional[str] = None
    traceback: Optional[str] = None
    timestamp: str
    path: Optional[str] = None
    request_id: Optional[str] = None


class ErrorLogEntry(BaseModel):
    """错误日志条目"""
    id: str
    timestamp: str
    code: int
    type: str
    message: str
    path: Optional[str] = None
    user_id: Optional[uuid.UUID] = None


def _should_show_details(is_authenticated: bool = False, is_admin: bool = False) -> bool:
    """
    根据配置和用户权限决定是否显示详细错误信息

    Args:
        is_authenticated: 用户是否已认证
        is_admin: 用户是否为管理员

    Returns:
        bool: 是否显示详细信息
    """
    config = get_config()

    # 调试模式始终显示详细信息
    if config.app.debug:
        return True

    # 生产环境下，仅管理员可以查看详细信息
    return is_admin


def _should_show_traceback(is_admin: bool = False) -> bool:
    """
    根据配置和用户权限决定是否显示堆栈跟踪

    Args:
        is_admin: 用户是否为管理员

    Returns:
        bool: 是否显示堆栈跟踪
    """
    config = get_config()

    # 调试模式和管理员可以查看堆栈跟踪
    return config.app.debug or is_admin


@router.get("/info/{error_code}", response_model=ErrorInfoResponse)
async def get_error_info(
    error_code: int,
    request: Request,
    message: Optional[str] = None,
    error_type: Optional[str] = None,
    details: Optional[str] = None,
    request_id: Optional[str] = None,
    current_user: Optional[User] = Depends(get_current_user)
):
    """
    获取错误详细信息

    根据配置和用户权限返回不同详细程度的错误信息
    - 调试模式：返回完整错误详情和堆栈跟踪
    - 管理员：返回完整错误详情和堆栈跟踪
    - 普通用户：仅返回状态码和基础错误信息

    Args:
        error_code: HTTP 错误状态码
        message: 错误消息
        error_type: 错误类型
        details: 错误详情
        request_id: 请求ID
        current_user: 当前用户信息（可选）

    Returns:
        ErrorInfoResponse: 错误信息响应
    """
    from datetime import datetime

    is_authenticated = current_user is not None
    is_admin = current_user.is_admin if current_user else False

    show_details = _should_show_details(is_authenticated, is_admin)
    show_traceback = _should_show_traceback(is_admin)

    # 构建基础响应
    response = ErrorInfoResponse(
        code=error_code,
        message=message or _get_default_message(error_code, request),
        type=error_type or "UnknownError",
        timestamp=datetime.now().isoformat(),
        path=str(request.url.path) if request else None,
        request_id=request_id
    )

    # 根据权限添加详细信息
    if show_details:
        response.details = details

    # 根据权限添加堆栈跟踪
    if show_traceback and details:
        response.traceback = details

    return response


def _as_uuid(value: object) -> Optional[uuid.UUID]:
    """审计条目里的 user_id 是字符串（JSON 落盘），模型要求 UUID；非法值按匿名处理。"""
    if value is None or isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        return None


@router.get("/recent", response_model=list[ErrorLogEntry])
async def get_recent_errors(
    limit: int = Query(10, ge=1, le=AUDIT_MAX_PAGE_SIZE, description="返回条目数上限"),
    days: int = Query(
        AUDIT_DEFAULT_LOOKBACK_DAYS,
        ge=1,
        le=AUDIT_MAX_LOOKBACK_DAYS,
        description="向前回看的天数（含今天，1-90）",
    ),
    current_user: User = Depends(get_current_admin_user)
):
    """
    获取最近的错误日志（仅管理员可用）

    数据源是 ``audit.log`` 里 ``status_code >= 500`` 的 HTTP 条目：中间件把
    这类响应用 ERROR 级记录，条目自带方法、路径、用户与错误摘要。4xx 属预期
    拒绝，不在本列表内。

    Args:
        limit: 返回条目数上限
        days: 向前回看的天数（含今天）；窗口外的错误不返回
        current_user: 当前管理员用户

    Returns:
        list[ErrorLogEntry]: 错误日志列表（时间**新→旧**）
    """
    from app.services.repository.audit_query_service import recent_errors

    entries = await recent_errors(limit=limit, days=days)
    return [
        ErrorLogEntry(
            id=str(entry.get("request_id") or f"{entry.get('timestamp')}-{index}"),
            timestamp=str(entry.get("timestamp") or ""),
            code=int(entry.get("status_code") or 500),
            type="HTTPError",
            message=str(entry.get("error") or "Internal Server Error"),
            path=entry.get("path"),
            user_id=_as_uuid(entry.get("user_id")),
        )
        for index, entry in enumerate(entries)
    ]


@router.post("/report")
async def report_error(
    error_data: dict,
    request: Request,
    current_user: Optional[User] = Depends(get_current_user)
):
    """
    接收前端报告的错误
    
    用于前端捕获到未处理的错误时上报给服务端
    
    Args:
        error_data: 错误数据
        request: 请求对象
        current_user: 当前用户信息（可选）
        
    Returns:
        dict: 处理结果
    """
    from datetime import datetime
    import logging
    
    logger = logging.getLogger(__name__)
    
    # 记录前端错误
    error_info = {
        "timestamp": datetime.now().isoformat(),
        "user_agent": request.headers.get("user-agent"),
        "client_ip": request.client.host if request.client else None,
        "user_id": current_user.id if current_user else None,
        "error": error_data
    }
    
    logger.error(f"Frontend error reported: {error_info}")
    
    return {"status": "received", "message": "Error reported successfully"}


def _get_default_message(error_code: int, request: Optional[Request] = None) -> str:
    """
    根据错误码与 `Accept-Language` 请求头获取默认错误消息

    Args:
        error_code: HTTP 状态码
        request: 请求对象（用于解析语言，可为 None）

    Returns:
        str: 默认错误消息（已本地化，默认中文）
    """
    from app.core.i18n import normalize_locale

    locale = normalize_locale(request.headers.get("accept-language")) if request else "zh"

    messages = {
        "zh": {
            400: "请求错误",
            401: "未授权",
            403: "禁止访问",
            404: "页面未找到",
            408: "请求超时",
            409: "资源冲突",
            500: "服务器内部错误",
            502: "网关错误",
            503: "服务不可用",
            504: "网关超时",
        },
        "en": {
            400: "Bad Request",
            401: "Unauthorized",
            403: "Forbidden",
            404: "Not Found",
            408: "Request Timeout",
            409: "Conflict",
            500: "Internal Server Error",
            502: "Bad Gateway",
            503: "Service Unavailable",
            504: "Gateway Timeout",
        },
    }
    return messages.get(locale, messages["zh"]).get(error_code, "未知错误" if locale == "zh" else "Unknown Error")

