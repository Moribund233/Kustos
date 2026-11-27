"""server-plane 只读工具：PR / Issue / 仓库成员。"""
from __future__ import annotations

import re
from typing import Any, Dict

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool
from app.services.agent.tools._helpers import _trim_list

_P = "string"


def _tool_number(args: Dict[str, Any]) -> str:
    """工具参数里的 Issue/PR 编号：8-32 位十六进制，非法值返回空串。"""
    number = str(args.get("number") or "").strip().lower()
    return number if re.fullmatch(r"[0-9a-f]{8,32}", number) else ""


async def _list_pull_requests(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.collaboration.pull_request_service import list_pull_requests

    data = await list_pull_requests(
        ctx.db, ctx.repository_id,
        status=args.get("status"),
        limit=min(int(args.get("limit") or 20), get_config().agent.list_items_max),
    )
    return _trim_list(data, "pull_requests")


async def _get_pull_request(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.services.collaboration.pull_request_service import get_pull_request

    number = _tool_number(args)
    if not number:
        return {"error": "number 非法"}
    return await get_pull_request(ctx.db, ctx.repository_id, number, include_details=True)


async def _list_issues(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.collaboration.issue_service import list_issues

    assignee_id = None
    assignee = str(args.get("assignee") or "").strip()
    if assignee:
        from sqlalchemy import select

        from app.models.user import User

        user = (
            await ctx.db.execute(select(User).where(User.username == assignee))
        ).scalar_one_or_none()
        if user is None:
            return {"error": f"用户不存在: {assignee}"}
        assignee_id = user.id

    data = await list_issues(
        ctx.db, ctx.repository_id,
        status=args.get("status"),
        label=args.get("label"),
        assignee_id=assignee_id,
        limit=min(int(args.get("limit") or 20), get_config().agent.list_items_max),
    )
    out = _trim_list(data, "issues")
    # priority 不在 service 过滤面内：取回后本地过滤（有界）
    priority = str(args.get("priority") or "").strip()
    if priority:
        items = [
            i for i in (out.get("items") or [])
            if isinstance(i, dict) and i.get("priority") == priority
        ]
        return {"items": items, "total": len(items), "priority_filter": priority}
    return out


async def _list_members(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from sqlalchemy import select

    from app.core.config import get_config
    from app.models.repository_member import RepositoryMember
    from app.models.user import User

    role = str(args.get("role") or "").strip()
    stmt = (
        select(RepositoryMember, User)
        .join(User, User.id == RepositoryMember.user_id)
        .where(
            RepositoryMember.repository_id == ctx.repository_id,
            RepositoryMember.is_active.is_(True),
        )
    )
    if role:
        stmt = stmt.where(RepositoryMember.role == role)
    rows = (await ctx.db.execute(stmt)).all()
    cap = get_config().agent.list_items_max
    members = [
        {"username": u.username, "name": u.full_name, "role": m.role}
        for m, u in rows
    ]
    return {"members": members[:cap], "truncated": len(members) > cap}


async def _get_issue(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.services.collaboration.issue_service import get_issue

    number = _tool_number(args)
    if not number:
        return {"error": "number 非法"}
    return await get_issue(ctx.db, ctx.repository_id, number, include_details=True)


def register() -> None:
    register_tool(ToolSpec(
        name="list_pull_requests",
        description="列出仓库的 Pull Request。",
        parameters={
            "type": "object",
            "properties": {
                "status": {"type": _P, "description": "open/closed/merged 等"},
                "limit": {"type": "integer", "description": "最大条数，默认 20"},
            },
        },
        handler=_list_pull_requests,
    ))
    register_tool(ToolSpec(
        name="get_pull_request",
        description="按 PR 编号获取详情。",
        parameters={
            "type": "object",
            "properties": {"number": {"type": _P, "description": "PR 编号（支持短哈希）"}},
            "required": ["number"],
        },
        handler=_get_pull_request,
    ))
    register_tool(ToolSpec(
        name="list_issues",
        description="列出/筛选仓库的 Issue（status / label / assignee 用户名 / priority）。",
        parameters={
            "type": "object",
            "properties": {
                "status": {"type": _P, "description": "open/closed 等"},
                "label": {"type": _P, "description": "标签名"},
                "assignee": {"type": _P, "description": "指派人用户名"},
                "priority": {"type": _P, "description": "low/medium/high/critical"},
                "limit": {"type": "integer", "description": "最大条数，默认 20"},
            },
        },
        handler=_list_issues,
    ))
    register_tool(ToolSpec(
        name="list_members",
        description="列出仓库成员（用户名/姓名/角色），可按 role 过滤——用于 @ 对的人。",
        parameters={
            "type": "object",
            "properties": {
                "role": {"type": _P, "description": "可选，admin/write/read/developer 等"},
            },
        },
        handler=_list_members,
    ))
    register_tool(ToolSpec(
        name="get_issue",
        description="按 Issue 编号获取详情。",
        parameters={
            "type": "object",
            "properties": {"number": {"type": _P, "description": "Issue 编号（支持短哈希）"}},
            "required": ["number"],
        },
        handler=_get_issue,
    ))
