"""server-plane 只读工具：构建状态与日志。"""
from __future__ import annotations

from typing import Any, Dict

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool

_P = "string"


def _build_row(build) -> Dict[str, Any]:
    return {
        "id": str(build.id),
        "branch": build.branch,
        "commit_sha": build.commit_sha,
        "status": build.status,
        "commit_message": build.commit_message,
        "failure_summary": getattr(build, "failure_summary", None),
        "started_at": build.started_at.isoformat() if build.started_at else None,
        "finished_at": build.finished_at.isoformat() if build.finished_at else None,
        "details_url": build.details_url,
    }


async def _get_build_status(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.integration.build_service import BuildService

    builds = await BuildService.get_builds_for_repository(
        ctx.db, ctx.repository_id,
        limit=min(int(args.get("limit") or 20), get_config().agent.list_items_max),
        branch=args.get("branch"), status=args.get("status"),
    )
    return {"builds": [_build_row(b) for b in builds]}


async def _get_build_logs(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    import uuid as uuid_mod

    from sqlalchemy import func, select

    from app.models.build_log_entry import BuildLogEntry
    from app.services.integration.build_service import BuildService

    if not ctx.repository_id:
        return {"error": "缺少仓库上下文"}
    try:
        build_id = uuid_mod.UUID(str(args.get("build_id")))
    except (ValueError, TypeError):
        return {"error": "build_id 非法"}
    build = await BuildService.get_build(db=ctx.db, build_id=build_id)
    if build.repo_id != ctx.repository_id:
        return {"error": "build 不属于当前仓库"}

    # 禁整段回灌：默认尾部 tail 条 + 可选关键字过滤，单行也有界
    tail = min(max(1, int(args.get("tail") or 200)), 500)
    keyword = str(args.get("keyword") or "").strip()

    stmt = select(BuildLogEntry).where(BuildLogEntry.build_id == build_id)
    count_stmt = select(func.count()).select_from(BuildLogEntry).where(
        BuildLogEntry.build_id == build_id
    )
    if keyword:
        like = f"%{keyword}%"
        stmt = stmt.where(BuildLogEntry.line.ilike(like))
        count_stmt = count_stmt.where(BuildLogEntry.line.ilike(like))

    total = int((await ctx.db.execute(count_stmt)).scalar_one())
    rows = (
        await ctx.db.execute(stmt.order_by(BuildLogEntry.seq.desc()).limit(tail))
    ).scalars().all()
    entries = [
        {"seq": r.seq, "stream": r.stream, "line": (r.line or "")[:1000]}
        for r in reversed(rows)
    ]
    return {
        "build_id": str(build_id),
        "status": build.status,
        "failure_summary": getattr(build, "failure_summary", None),
        "entries": entries,
        "total": total,
        "returned": len(entries),
        "truncated": total > len(entries),
    }


def register() -> None:
    register_tool(ToolSpec(
        name="get_build_status",
        description="列出仓库最近的构建状态（含失败结构摘要）。可按 branch / status 过滤。",
        parameters={
            "type": "object",
            "properties": {
                "branch": {"type": _P, "description": "可选，按分支过滤"},
                "status": {"type": _P, "description": "可选，pending/running/success/failure/error/cancelled"},
                "limit": {"type": "integer", "description": "最大条数，默认 20"},
            },
        },
        handler=_get_build_status,
    ))
    register_tool(ToolSpec(
        name="get_build_logs",
        description=(
            "读取构建日志的**尾部**（默认 200 行）并可按关键字过滤——"
            "禁整段日志回灌；先用 get_build_status 的 failure_summary 定位，再取尾部细节。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "build_id": {"type": _P, "description": "构建 ID（build_status.id）"},
                "tail": {"type": "integer", "description": "取尾部行数，默认 200（上限 500）"},
                "keyword": {"type": _P, "description": "可选，仅返回包含该关键字的行"},
            },
            "required": ["build_id"],
        },
        handler=_get_build_logs,
    ))
