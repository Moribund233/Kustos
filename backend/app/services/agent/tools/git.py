"""server-plane 只读工具：提交历史与差异。"""
from __future__ import annotations

from typing import Any, Dict, List

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool
from app.services.agent.tools._helpers import _regions, _render_patch

_P = "string"


async def _list_commits(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.repository.repository_browser_service import get_commits

    data = await get_commits(
        ctx.repo_path,
        ref=str(args.get("ref") or "HEAD"),
        path=args.get("path") or None,
        page=max(1, int(args.get("page") or 1)),
        per_page=min(int(args.get("per_page") or 20), get_config().agent.list_items_max),
    )
    commits = data.get("commits") or []
    return {
        "commits": [
            {
                "sha": c.get("sha"),
                "message": c.get("message"),
                "author": (c.get("author") or {}).get("name"),
                "date": c.get("date"),
            }
            for c in commits
        ],
        "pagination": data.get("pagination"),
        "is_empty": data.get("is_empty", False),
    }


async def _get_commit(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.repository.repository_browser_service import get_commits, get_diff

    ref = str(args.get("ref") or "").strip()
    if not ref:
        return {"error": "ref 为空"}
    # 用提交历史接口取元信息（含 parents），比另开一次解析更稳
    hist = await get_commits(ctx.repo_path, ref=ref, page=1, per_page=1)
    commits = hist.get("commits") or []
    if not commits:
        return {"error": f"提交不存在: {ref}"}
    meta = commits[0]
    parents = meta.get("parents") or []
    # 根提交无父 → base=None（get_diff 对空树对比）
    diff = await get_diff(ctx.repo_path, base=(parents[0] if parents else None), head=meta["sha"])
    files = diff.get("files") or []
    result: Dict[str, Any] = {
        "sha": meta["sha"],
        "message": meta["message"],
        "author": (meta.get("author") or {}).get("name"),
        "date": meta.get("date"),
        "parents": parents,
        "files": _regions(files),
        "stats": diff.get("stats"),
    }
    if bool(args.get("include_patch", False)):
        # 正文默认不回灌；显式请求时给有界 patch，超出置 truncated
        patch, patch_truncated = _render_patch(files, get_config().agent.read_file_max_chars)
        result["patch"] = patch
        result["patch_truncated"] = patch_truncated
    return result


async def _get_diff(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.repository.repository_browser_service import get_diff

    head = str(args.get("head") or "").strip()
    if not head:
        return {"error": "head 为空"}
    base = str(args.get("base") or "").strip() or None
    diff = await get_diff(ctx.repo_path, base=base, head=head)
    files = diff.get("files") or []
    path = str(args.get("path") or "").strip()
    if path:
        files = [f for f in files
                 if (f.get("new_path") or f.get("old_path") or "").startswith(path)]
    result: Dict[str, Any] = {"files": _regions(files), "stats": diff.get("stats")}
    if bool(args.get("include_patch", False)):
        patch, patch_truncated = _render_patch(files, get_config().agent.read_file_max_chars)
        result["patch"] = patch
        result["patch_truncated"] = patch_truncated
    return result


async def _blame_file(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.services.repository.repository_browser_service import get_blame

    path = str(args.get("path") or "").strip()
    if not path:
        return {"error": "path 为空"}
    # 按行区间限定可选范围，避免整文件追溯回灌
    start = max(1, int(args.get("start_line") or 1))
    end = int(args.get("end_line") or 0)
    data = await get_blame(ctx.repo_path, ref=str(args.get("ref") or "HEAD"), path=path)
    hunks = data.get("hunks") or []
    selected = []
    for h in hunks:
        h_start = int(h.get("final_start_line_number") or 0)
        h_end = h_start + int(h.get("lines_in_hunk") or 0) - 1
        if h_end < start or (end and h_start > end):
            continue
        commit = h.get("commit") or {}
        selected.append({
            "start_line": h_start,
            "lines": h.get("lines_in_hunk"),
            "commit": commit.get("sha"),
            "summary": commit.get("summary"),
            "author": (commit.get("author") or {}).get("name"),
            "date": (commit.get("author") or {}).get("date"),
        })
    return {"path": path, "ref": data.get("ref"), "hunks": selected,
            "is_empty": data.get("is_empty", False)}


async def _compare_refs(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.repository.repository_browser_service import compare

    base = str(args.get("base") or "").strip()
    head = str(args.get("head") or "").strip()
    if not base or not head:
        return {"error": "base / head 均必填"}
    data = await compare(ctx.repo_path, base=base, head=head)
    commits = data.get("commits") or []
    cap = get_config().agent.list_items_max
    return {
        "base": data.get("base"),
        "head": data.get("head"),
        "merge_base": data.get("merge_base"),
        "ahead_by": data.get("ahead_by"),
        "files": _regions(data.get("files") or []),
        "stats": data.get("stats"),
        "commits": [
            {"sha": c.get("sha"), "message": c.get("summary") or c.get("message")}
            for c in commits[:cap]
        ],
        "commits_truncated": len(commits) > cap,
    }


def register() -> None:
    register_tool(ToolSpec(
        name="list_commits",
        description="列出提交历史（SHA/摘要/作者/时间）。path 限定某文件或目录的历史。",
        parameters={
            "type": "object",
            "properties": {
                "ref": {"type": _P, "description": "分支/标签/提交，默认 HEAD"},
                "path": {"type": _P, "description": "可选，文件或目录路径"},
                "page": {"type": "integer", "description": "页码，默认 1"},
                "per_page": {"type": "integer", "description": "每页条数，默认 20"},
            },
        },
        handler=_list_commits,
    ))
    register_tool(ToolSpec(
        name="get_commit",
        description=(
            "审查单个提交：返回改动文件、状态、增删行数与新侧改动**行区间**"
            "（结论+指针——正文请用 read_file 按区间取，勿整文件重读）。"
            "ref 可为提交 SHA/分支/标签；include_patch=true 时附有界 unified patch。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "ref": {"type": _P, "description": "提交 SHA / 分支 / 标签"},
                "include_patch": {"type": "boolean", "description": "是否返回 patch 正文（默认 false）"},
            },
            "required": ["ref"],
        },
        handler=_get_commit,
    ))
    register_tool(ToolSpec(
        name="get_diff",
        description=(
            "比较 base→head 的差异（base 省略则与空树对比）：返回文件级统计与新侧行区间；"
            "include_patch=true 时附有界 unified patch。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "base": {"type": _P, "description": "基准 ref（省略=空树）"},
                "head": {"type": _P, "description": "目标 ref"},
                "path": {"type": _P, "description": "可选，按路径前缀过滤"},
                "include_patch": {"type": "boolean", "description": "是否返回 patch 正文（默认 false）"},
            },
            "required": ["head"],
        },
        handler=_get_diff,
    ))
    register_tool(ToolSpec(
        name="blame_file",
        description="文件行级追溯：某段代码的每一块「谁在哪个提交改的」。可用 start_line/end_line 限定区间。",
        parameters={
            "type": "object",
            "properties": {
                "path": {"type": _P, "description": "文件路径"},
                "ref": {"type": _P, "description": "分支/提交，默认 HEAD"},
                "start_line": {"type": "integer", "description": "可选，起始行"},
                "end_line": {"type": "integer", "description": "可选，结束行"},
            },
            "required": ["path"],
        },
        handler=_blame_file,
    ))
    register_tool(ToolSpec(
        name="compare_refs",
        description="GitHub 风格 base...head 对比：merge_base / 领先提交数 / 文件级改动统计 / 领先提交列表。",
        parameters={
            "type": "object",
            "properties": {
                "base": {"type": _P, "description": "基准 ref"},
                "head": {"type": _P, "description": "目标 ref"},
            },
            "required": ["base", "head"],
        },
        handler=_compare_refs,
    ))
