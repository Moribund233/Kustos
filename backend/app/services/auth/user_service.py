"""
用户服务层

处理与用户相关的所有业务逻辑
"""
import hashlib
import os
import shutil
import logging
from pathlib import Path
from typing import Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import uuid
from app.models import User
from app.core.exception import ValidationException, NotFoundException, ConflictException, AuthenticationException
from app.services.auth import device_service, token_service
from app.services.auth.token_service import create_token_pair
from app.utils.password_utils import verify_password, get_password_hash
from app.utils.response_builder import build_user_response
from app.core.config import get_config_value

# 日志记录器
logger = logging.getLogger(__name__)

# 头像存储目录（回退默认值；运行期优先读 [storage] 配置，
# ``upload_root`` 拼接 ``avatars`` 子目录）
AVATAR_UPLOAD_DIR = Path("./data/uploads/avatars").resolve()
AVATAR_MAX_SIZE = 5 * 1024 * 1024  # 5MB
AVATAR_ALLOWED_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
}


def _avatar_upload_dir() -> Path:
    """头像目录 = ``[storage].upload_root/avatars``（默认 ./data/uploads/avatars）"""
    root = Path(get_config_value("storage", "upload_root", "./data/uploads"))
    return (root / "avatars").resolve()


def _avatar_max_size() -> int:
    """头像大小上限（默认 5MB）"""
    return int(get_config_value("storage", "avatar_max_size", AVATAR_MAX_SIZE))


def user_to_dict(user: User) -> dict:
    """
    将用户对象转换为字典（排除敏感字段）

    使用 response_builder.build_user_response 统一构建响应。

    Args:
        user: User 模型对象

    Returns:
        dict: 用户数据字典（不包含密码）
    """
    return build_user_response(user)


async def get_users(db: AsyncSession):
    """
    获取所有用户

    Args:
        db: 异步数据库会话

    Returns:
        list[dict]: 用户列表（不包含密码）
    """
    result = await db.execute(select(User))
    users = result.scalars().all()
    return [user_to_dict(user) for user in users]


async def get_user_by_id(user_id: uuid.UUID, db: AsyncSession):
    """
    根据ID获取用户

    Args:
        user_id: 用户ID
        db: 异步数据库会话

    Returns:
        dict: 用户信息（不包含密码）

    Raises:
        NotFoundException: 用户不存在时抛出404异常
    """
    result = await db.execute(select(User).filter(User.id == user_id))
    user = result.scalar_one_or_none()
    if user is None:
        raise NotFoundException(detail="User not found", error_code="user_not_found")
    return user_to_dict(user)


async def create_user(user_data: dict, db: AsyncSession):
    """
    创建新用户

    Args:
        user_data: 用户信息
        db: 异步数据库会话

    Returns:
        dict: 创建的用户信息

    Raises:
        ConflictException: 用户名或邮箱已存在时抛出409异常
    """
    # 检查用户名是否已存在
    result = await db.execute(select(User).filter(User.username == user_data["username"]))
    existing_user = result.scalar_one_or_none()
    if existing_user:
        raise ConflictException(detail="Username already exists", error_code="username_already_exists")

    # 检查邮箱是否已存在
    result = await db.execute(select(User).filter(User.email == user_data["email"]))
    existing_email = result.scalar_one_or_none()
    if existing_email:
        raise ConflictException(detail="Email already exists", error_code="email_already_exists")

    # 创建新用户
    db_user = User(
        username=user_data["username"],
        email=user_data["email"],
        password=get_password_hash(user_data["password"]),
        full_name=user_data.get("full_name"),
        is_active=user_data.get("is_active", True),
        is_admin=user_data.get("is_admin", False)
    )

    db.add(db_user)
    await db.flush()
    await db.refresh(db_user)

    return user_to_dict(db_user)


async def update_user(user_id: uuid.UUID, user_data: dict, db: AsyncSession, current_user: User | None = None):
    """
    更新用户信息

    权限规则：
    - 普通用户只能更新自己的信息
    - 管理员可以更新任何用户的信息

    Args:
        user_id: 用户ID
        user_data: 更新的用户信息
        db: 异步数据库会话
        current_user: 当前认证用户，用于权限检查

    Returns:
        dict: 更新后的用户信息

    Raises:
        NotFoundException: 用户不存在时抛出404异常
        AuthorizationException: 无权限时抛出403异常
    """
    from app.core.exception import AuthorizationException

    result = await db.execute(select(User).filter(User.id == user_id))
    db_user = result.scalar_one_or_none()
    if db_user is None:
        raise NotFoundException(detail="User not found", error_code="user_not_found")

    # 权限检查：只能更新自己的信息，或管理员可以更新任何用户
    if current_user and current_user.id != user_id and not current_user.is_admin:
        raise AuthorizationException(detail="You don't have permission to update this user", error_code="user_update_forbidden")

    # 管理员角色守卫（仅管理员可修改 is_admin）
    new_admin_flag = user_data.get("is_admin")
    if "is_admin" in user_data and new_admin_flag is not None:
        if not current_user or not current_user.is_admin:
            raise AuthorizationException(
                detail="Only administrators can change admin role",
                error_code="admin_role_forbidden",
            )
        # 禁止自降级
        if current_user.id == user_id and not new_admin_flag and db_user.is_admin:
            raise AuthorizationException(
                detail="Administrators cannot demote themselves",
                error_code="admin_self_demote_forbidden",
            )
        # 禁止移除最后一个管理员
        if db_user.is_admin and not new_admin_flag:
            admin_count = await _count_admins(db)
            if admin_count <= 1:
                raise ValidationException(
                    detail="Cannot remove the last administrator",
                    error_code="admin_remove_last_forbidden",
                )

    # 改邮箱等同于换了一个待验证地址：先查重，再对旧地址签发的令牌作废
    new_email = user_data.get("email")
    email_changed = new_email is not None and new_email != db_user.email
    if email_changed:
        duplicate = await db.execute(select(User).where(User.email == new_email))
        if duplicate.scalar_one_or_none() is not None:
            raise ConflictException(
                detail="Email already exists", error_code="email_already_exists"
            )

    # 更新用户信息（排除敏感字段）
    for key, value in user_data.items():
        if key == "password":
            # 如果更新密码，需要哈希处理
            value = get_password_hash(value)
        if key == "is_admin" and value is None:
            # 显式传 null 视为不修改管理员状态
            continue
        if hasattr(db_user, key):
            setattr(db_user, key, value)

    await db.flush()
    if email_changed:
        from app.services.auth import email_token_service

        await email_token_service.request_verification(db, new_email)
    await db.refresh(db_user)

    return user_to_dict(db_user)


async def _count_admins(db: AsyncSession) -> int:
    """统计当前管理员数量"""
    from sqlalchemy import func

    result = await db.execute(
        select(func.count()).select_from(User).where(User.is_admin.is_(True))
    )
    return int(result.scalar_one())


async def admin_reset_password(user_id: uuid.UUID, new_password: str, db: AsyncSession, current_user: User | None = None):
    """
    管理员重置指定用户密码（不需要旧密码）

    用于管理员账号生命周期管理，例如初始密码引导、员工离职/遗忘密码重置。

    Args:
        user_id: 目标用户ID
        new_password: 新密码
        db: 异步数据库会话
        current_user: 当前认证管理员用户

    Returns:
        dict: 重置成功消息

    Raises:
        AuthorizationException: 非管理员时抛出403异常
        NotFoundException: 用户不存在时抛出404异常
        ValidationException: 新密码不符合要求时抛出422异常
    """
    from app.core.exception import AuthorizationException

    if not current_user or not current_user.is_admin:
        raise AuthorizationException(detail="Admin permission required", error_code="admin_required")

    if not new_password or len(new_password) < 6:
        raise ValidationException(detail="New password must be at least 6 characters", error_code="user_password_too_short")

    result = await db.execute(select(User).filter(User.id == user_id))
    db_user = result.scalar_one_or_none()
    if db_user is None:
        raise NotFoundException(detail="User not found", error_code="user_not_found")

    db_user.password = get_password_hash(new_password)
    await db.flush()
    await db.refresh(db_user)

    logger.info(f"管理员 {current_user.username} 重置了用户 {db_user.username} 的密码")
    return {"message": "Password reset successfully"}


async def delete_user(user_id: uuid.UUID, db: AsyncSession):
    """
    删除用户（软删除：停用账号，保留历史留痕）

    用户是 PR / Issue / 评审 / 活动等协作资产的作者，物理删除会连带摧毁
    他人可见的历史，且 users.id 被 30 列外键引用（其中 23 列为 NOT NULL，
    数据库层未配级联），硬删必然撞外键约束。因此此处只把账号置为停用：

    - 已登录会话：``deps.get_current_user`` / ``get_optional_user`` 见
      ``is_active`` 为假即 401；
    - 刷新令牌：``token_service.refresh_access_token`` 同样拒绝换发；
    - 重新登录：``login_user`` 拒绝（见该函数）。

    重复调用幂等：已停用的账号再删一次仍返回成功。

    Args:
        user_id: 用户ID
        db: 异步数据库会话

    Returns:
        dict: 成功消息

    Raises:
        NotFoundException: 用户不存在时抛出404异常
        ValidationException: 目标是最后一个管理员时抛出400异常
    """
    result = await db.execute(select(User).filter(User.id == user_id))
    db_user = result.scalar_one_or_none()
    if db_user is None:
        raise NotFoundException(detail="User not found", error_code="user_not_found")

    # 禁止删除最后一个管理员
    if db_user.is_admin:
        admin_count = await _count_admins(db)
        if admin_count <= 1:
            raise ValidationException(
                detail="Cannot delete the last administrator",
                error_code="admin_delete_last_forbidden",
            )

    if db_user.is_active:
        db_user.is_active = False
        await db.flush()

    return {"message": "User deactivated successfully"}


async def change_password(user: User, old_password: str, new_password: str, db: AsyncSession):
    """
    修改当前用户密码

    必须提供正确的旧密码才能设置新密码。

    Args:
        user: 当前用户对象
        old_password: 旧密码
        new_password: 新密码
        db: 异步数据库会话

    Returns:
        dict: 成功消息

    Raises:
        AuthenticationException: 旧密码错误时抛出401异常
        ValidationException: 新密码不符合要求时抛出422异常
    """
    if not old_password or not new_password:
        raise ValidationException(detail="Old password and new password are required", error_code="user_passwords_required")

    if len(new_password) < 6:
        raise ValidationException(detail="New password must be at least 6 characters", error_code="user_password_too_short")

    if not verify_password(old_password, user.password):
        raise AuthenticationException(detail="Invalid old password", error_code="invalid_old_password")

    user.password = get_password_hash(new_password)
    await db.flush()
    await db.refresh(user)

    return {"message": "Password changed successfully"}


async def login_user(credentials: dict, db: AsyncSession, ip: Optional[str] = None):
    """
    用户登录（异步版本）

    Args:
        credentials: 登录凭证，包含用户名和密码；可选 ``device_id`` /
            ``device_name`` / ``platform``，用于登记登录设备
        db: 异步数据库会话
        ip: 来源 IP（登记设备时记录，可为空）

    Returns:
        dict: 登录成功后的用户信息

    Raises:
        ValidationException: 请求参数不完整时抛出422异常
        AuthenticationException: 用户名或密码错误时抛出401异常
    """
    # 验证请求参数
    if "username" not in credentials or "password" not in credentials:
        raise ValidationException(detail="Username and password are required", error_code="user_credentials_required")

    # 查找用户（异步）
    result = await db.execute(select(User).filter(User.username == credentials["username"]))
    user = result.scalar_one_or_none()

    # 验证用户是否存在以及密码是否正确
    if not user or not verify_password(credentials["password"], user.password):
        raise AuthenticationException(detail="Invalid username or password", error_code="invalid_credentials")

    # 停用账号（软删除后的状态）不得再次登录换发令牌；
    # 放在密码校验之后，避免泄露「该用户名存在」。
    if not user.is_active:
        raise AuthenticationException(detail="User is inactive", error_code="user_inactive")

    # 登录成功，创建令牌对（设备标识随家族链传递）
    device_id, device_name, platform = device_service.normalize_device(
        credentials.get("device_id"),
        credentials.get("device_name"),
        credentials.get("platform"),
    )
    extra_claims = {"device_id": device_id} if device_id else None
    tokens = create_token_pair(user, extra_claims=extra_claims)

    if device_id:
        family_id = token_service.verify_token(
            tokens["refresh_token"], token_type="refresh"
        ).family_id
        await device_service.register_login(
            db, user.id, family_id, device_id, device_name, platform, ip
        )
        await db.commit()

    # 返回用户信息和令牌
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "is_active": user.is_active,
        "is_admin": user.is_admin,
        "token": tokens["access_token"],
        "refresh_token": tokens["refresh_token"]
    }


async def authenticate_user(username: str, password: str, db: AsyncSession) -> User | None:
    """
    验证用户凭据（异步版本）

    Args:
        username: 用户名
        password: 密码
        db: 异步数据库会话

    Returns:
        User | None: 认证成功返回用户对象，失败返回 None
    """
    from app.utils.password_utils import verify_password

    # 查找用户（异步）
    result = await db.execute(select(User).filter(User.username == username))
    user = result.scalar_one_or_none()

    if not user:
        return None

    # 验证密码
    if verify_password(password, user.password):
        return user

    return None


def _get_avatar_file_path(user_id: uuid.UUID, ext: str) -> Path:
    """获取头像文件存储路径"""
    avatar_dir = _avatar_upload_dir()
    avatar_dir.mkdir(parents=True, exist_ok=True)
    return avatar_dir / f"{user_id}{ext}"


def _get_avatar_content_type(file_path: Path) -> str:
    """根据文件扩展名获取 Content-Type"""
    ext = file_path.suffix.lower()
    for content_type, suffix in AVATAR_ALLOWED_CONTENT_TYPES.items():
        if suffix == ext:
            return content_type
    return "application/octet-stream"


async def update_user_avatar(
    user: User,
    filename: str,
    content_type: str,
    file_data: bytes,
    db: AsyncSession
) -> dict:
    """
    更新用户头像

    Args:
        user: 当前用户对象
        filename: 原始文件名
        content_type: HTTP Content-Type
        file_data: 文件二进制内容
        db: 异步数据库会话

    Returns:
        dict: 更新后的用户信息

    Raises:
        ValidationException: 文件类型或大小不符合要求
    """
    if not content_type or content_type not in AVATAR_ALLOWED_CONTENT_TYPES:
        raise ValidationException(
            detail=f"Invalid image format. Allowed: {', '.join(AVATAR_ALLOWED_CONTENT_TYPES.keys())}"
        , error_code="avatar_invalid_format")

    max_size = _avatar_max_size()
    if len(file_data) > max_size:
        raise ValidationException(detail=f"Avatar file too large. Max size: {max_size // 1024 // 1024}MB", error_code="avatar_too_large")

    ext = AVATAR_ALLOWED_CONTENT_TYPES[content_type]
    file_path = _get_avatar_file_path(user.id, ext)

    # 删除旧头像文件（如果扩展名不同）
    avatar_dir = _avatar_upload_dir()
    for old_file in avatar_dir.glob(f"{user.id}.*"):
        if old_file != file_path:
            try:
                old_file.unlink()
            except OSError:
                pass

    # 保存新头像
    with open(file_path, "wb") as f:
        f.write(file_data)

    # 更新用户头像 URL
    #
    # 文件名固定是 `{user_id}{ext}`，只改 URL 路径的话重传同一格式的头像
    # 地址完全不变，浏览器会继续用缓存里的旧图。把文件内容指纹拼进查询串：
    # 内容一变地址就变，缓存自然失效；内容没变则地址也不变，缓存仍可复用。
    avatar_url = f"/api/v1/users/{user.id}/avatar?v={hashlib.sha256(file_data).hexdigest()[:12]}"
    user.avatar_url = avatar_url
    await db.flush()
    await db.refresh(user)

    return build_user_response(user)


async def get_user_avatar(user_id: uuid.UUID) -> tuple[Path, str]:
    """
    获取用户头像文件

    Args:
        user_id: 用户ID

    Returns:
        tuple[Path, str]: 文件路径和 Content-Type

    Raises:
        NotFoundException: 头像文件不存在
    """
    for ext in AVATAR_ALLOWED_CONTENT_TYPES.values():
        file_path = _avatar_upload_dir() / f"{user_id}{ext}"
        if file_path.exists():
            return file_path, _get_avatar_content_type(file_path)

    raise NotFoundException(detail="Avatar not found", error_code="avatar_not_found")
