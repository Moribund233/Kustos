"""server-plane 只读工具：聊天记录检索（走房间成员权限边界）。"""
from __future__ import annotations

from typing import Any, Dict

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool

_P = "string"


async def _list_channel_messages(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    import uuid as uuid_mod
    from datetime import datetime

    from app.core.config import get_config
    from app.services.realtime.chat_service import ChatService

    if ctx.user_id is None:
        return {"error": "缺少用户上下文"}
    try:
        room_id = uuid_mod.UUID(str(args.get("room")))
    except (ValueError, TypeError):
        return {"error": "room 非法"}

    since = None
    raw_since = str(args.get("since") or "").strip()
    if raw_since:
        try:
            since = datetime.fromisoformat(raw_since.replace("Z", "+00:00"))
        except ValueError:
            return {"error": "since 非法（需 ISO 时间）"}

    # 读写走权限边界：get_messages 内部校验房间成员资格
    data = await ChatService.get_messages(
        ctx.db, room_id, ctx.user_id,
        limit=min(int(args.get("limit") or 30), get_config().agent.list_items_max),
        q=args.get("q"),
        after=since,
    )
    return {
        "messages": [
            {
                "sender": m.get("sender_username"),
                "message_type": m.get("message_type"),
                "content": (m.get("content") or "")[:2000],
                "created_at": m.get("created_at"),
            }
            for m in (data.get("messages") or [])
        ],
        "has_more": data.get("has_more"),
    }


async def _search_chat_decisions(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.realtime.chat_service import ChatService

    if ctx.user_id is None:
        return {"error": "缺少用户上下文"}
    query = str(args.get("query") or "").strip()
    if not query:
        return {"error": "query 为空"}
    # 仅搜索当前用户已加入的活跃房间（平台私有语料，走权限边界）
    data = await ChatService.search_messages(
        ctx.db, ctx.user_id, query,
        limit=min(int(args.get("limit") or 20), get_config().agent.list_items_max),
    )
    return {
        "messages": [
            {
                "room_name": m.get("room_name"),
                "sender": m.get("sender_username"),
                "content": (m.get("content") or "")[:2000],
                "created_at": m.get("created_at"),
            }
            for m in (data.get("messages") or [])
        ]
    }


def register() -> None:
    register_tool(ToolSpec(
        name="list_channel_messages",
        description=(
            "列出某聊天房间的消息（可选 since ISO 时间、q 关键字），用于回顾讨论；"
            "仅限本人为成员的房间。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "room": {"type": _P, "description": "聊天房间 ID"},
                "since": {"type": _P, "description": "可选，ISO 时间（只回该时间之后的消息）"},
                "q": {"type": _P, "description": "可选，内容关键字过滤"},
                "limit": {"type": "integer", "description": "最大条数，默认 30"},
            },
            "required": ["room"],
        },
        handler=_list_channel_messages,
    ))
    register_tool(ToolSpec(
        name="search_chat_decisions",
        description=(
            "在本人可访问的聊天房间内检索消息，回答「上次我们为什么选方案 X」——"
            "平台私有语料，通用 Agent 拿不到。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": _P, "description": "检索关键词"},
                "limit": {"type": "integer", "description": "最大条数，默认 20"},
            },
            "required": ["query"],
        },
        handler=_search_chat_decisions,
    ))
