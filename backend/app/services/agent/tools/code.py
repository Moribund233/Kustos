"""server-plane 只读工具：代码检索与读取。"""
from __future__ import annotations

from typing import Any, Dict, List

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool
from app.services.agent.tools._helpers import _clamp_text
from app.services.repository.repository_browser_service import get_blob_content, get_tree_entries

_P = "string"


async def _search_code(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.search.search_service import SearchService, search_results_cap

    query = str(args.get("query") or "").strip()
    if not query:
        return {"error": "query 为空"}
    # kill switch：search.enabled=false 时工具禁用（与 search_code 短路同源）
    if not get_config().search.enabled:
        return {"error": "搜索功能已禁用", "results": [], "truncated": False, "source": "none"}
    # 工具 cap 派生自 search.max_results（service 侧夹取是最终裁决方）
    max_results = min(int(args.get("max_results") or 20), search_results_cap())
    res = await SearchService().search_code(
        ctx.db, ctx.repository_id, ctx.repo_path, query,
        path=args.get("path"), max_results=max_results,
    )
    results: List[Dict[str, Any]] = []
    for r in res.results:
        item: Dict[str, Any] = {"file": r.file, "line": r.line, "content": r.content}
        if r.chunk is not None:
            item["symbol"] = r.chunk.symbol
            item["span"] = [r.chunk.start_line, r.chunk.end_line]
        results.append(item)
    return {
        "query": query,
        "results": results,
        "truncated": res.truncated,
        # 溯源：index=块级索引召回；git_tree=现场全扫兜底（索引缺失/超限/非默认分支），
        # 此时结果不带 symbol/span、覆盖面可能不全，模型应据此降低置信度
        "source": res.source,
        "semantic_used": res.semantic_used,
    }


async def _find_definition(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.search.search_service import SearchService

    name = str(args.get("name") or "").strip()
    if not name:
        return {"error": "name 为空"}
    # kill switch：search.enabled=false 时工具禁用（与 search_code 同口径）
    if not get_config().search.enabled:
        return {"error": "搜索功能已禁用", "definitions": [], "source": "none", "partial": False}
    result = await SearchService().find_definition(
        ctx.db, ctx.repository_id, name,
        exclude_tests=bool(args.get("exclude_tests", False)),
        repo_path=ctx.repo_path, ref=str(args.get("ref") or "") or None,
    )
    return {
        "name": name,
        "definitions": [
            {"file": h.file, "symbol": h.symbol, "kind": h.kind,
             "start_line": h.start_line, "end_line": h.end_line}
            for h in result.hits
        ],
        "source": result.source,
        "partial": result.partial,
    }


async def _find_usages(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.search.search_service import SearchService, search_results_cap

    name = str(args.get("name") or "").strip()
    if not name:
        return {"error": "name 为空"}
    # kill switch：search.enabled=false 时工具禁用
    if not get_config().search.enabled:
        return {"error": "搜索功能已禁用", "usages": [], "source": "none", "partial": False}
    result = await SearchService().find_usages(
        ctx.db, ctx.repository_id, name,
        # 工具 cap 派生自 search.max_results（原 300 硬上限随之收敛）
        max_results=min(int(args.get("max_results") or 100), search_results_cap()),
        exclude_tests=bool(args.get("exclude_tests", False)),
        repo_path=ctx.repo_path, ref=str(args.get("ref") or "") or None,
    )
    return {
        "name": name,
        "usages": [
            {"file": h.file, "line": h.line, "symbol": h.symbol,
             "start_line": h.start_line, "end_line": h.end_line}
            for h in result.hits
        ],
        "source": result.source,
        "partial": result.partial,
    }


async def _read_file(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config

    path = str(args.get("path") or "").strip()
    if not path:
        return {"error": "path 为空"}
    ref = str(args.get("ref") or "HEAD")
    data = await get_blob_content(ctx.repo_path, ref=ref, path=path)
    content = data.get("content") or ""
    lines = content.splitlines()
    total = len(lines)
    if total == 0:
        return {
            "file": path, "start_line": 0, "end_line": 0,
            "total_lines": 0, "content": "", "truncated": False,
        }
    start = max(1, int(args.get("start_line") or 1))
    end = min(total, int(args.get("end_line") or total))
    if end < start:
        end = start
    text = "\n".join(lines[start - 1:end])
    # 工具自夹取：超限显式置 truncated，避免依赖 runtime 兜底（兜底会切 JSON）
    text, truncated = _clamp_text(text, get_config().agent.read_file_max_chars)
    return {
        "file": path, "language": data.get("language"),
        "start_line": start, "end_line": end, "total_lines": total,
        "content": text, "truncated": truncated,
    }


async def _list_tree(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config

    path = str(args.get("path") or "")
    data = await get_tree_entries(
        ctx.repo_path, ref=str(args.get("ref") or "HEAD"), path=path
    )
    entries = data.get("entries") or []
    cap = get_config().agent.list_tree_max_entries
    return {"path": path, "entries": entries[:cap], "truncated": len(entries) > cap}


def register() -> None:
    register_tool(ToolSpec(
        name="search_code",
        description=(
            "在仓库代码中做子串检索，返回命中行及其所属符号块 file:start-end。"
            "结果带 source（index=块级索引召回；git_tree=现场全扫兜底，命中可能不全）"
            "与 semantic_used（语义检索是否实际参与），来源异常时勿据此断言「不存在」。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": _P, "description": "搜索关键词/子串"},
                "path": {"type": _P, "description": "可选，目录前缀"},
                "max_results": {"type": "integer", "description": "最大返回条数，默认 20"},
            },
            "required": ["query"],
        },
        handler=_search_code,
    ))
    register_tool(ToolSpec(
        name="find_definition",
        description=(
            "按精确符号名查找定义位置（跨文件）。块级索引只覆盖默认分支，"
            "分析其他分支请传 ref（将按该 ref 现场扫描，响应会带 source/partial）。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "name": {"type": _P, "description": "符号名，如 SearchService"},
                "ref": {"type": _P, "description": "分支/标签/提交，缺省为默认分支"},
                "exclude_tests": {"type": "boolean", "description": "是否排除测试文件"},
            },
            "required": ["name"],
        },
        handler=_find_definition,
    ))
    register_tool(ToolSpec(
        name="find_usages",
        description=(
            "按精确标识符名查找引用点（word 级），并给出引用点所在符号块。"
            "块级索引只覆盖默认分支，分析其他分支请传 ref。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "name": {"type": _P, "description": "标识符名"},
                "max_results": {"type": "integer", "description": "最大返回条数，默认 100"},
                "ref": {"type": _P, "description": "分支/标签/提交，缺省为默认分支"},
                "exclude_tests": {"type": "boolean", "description": "是否排除测试文件"},
            },
            "required": ["name"],
        },
        handler=_find_usages,
    ))
    register_tool(ToolSpec(
        name="read_file",
        description=(
            "读取仓库某文件的指定行区间（默认按需截断），避免整文件读取。"
            "对话历史已包含此前读过的内容：一次读全所需区间，"
            "勿重复请求重叠区间（重叠内容会随历史逐轮重放，浪费 token）。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "path": {"type": _P, "description": "文件路径"},
                "start_line": {"type": "integer", "description": "起始行（1-based）"},
                "end_line": {"type": "integer", "description": "结束行（含）"},
                "ref": {"type": _P, "description": "分支/提交，默认 HEAD"},
            },
            "required": ["path"],
        },
        handler=_read_file,
    ))
    register_tool(ToolSpec(
        name="list_tree",
        description="列出仓库某目录下的条目。",
        parameters={
            "type": "object",
            "properties": {
                "path": {"type": _P, "description": "目录路径，默认根"},
                "ref": {"type": _P, "description": "分支/提交，默认 HEAD"},
            },
        },
        handler=_list_tree,
    ))
