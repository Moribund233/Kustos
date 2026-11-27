"""server-plane 只读工具：责任域与复合审查（优先读变更图索引）。"""
from __future__ import annotations

import json
from typing import Any, Dict, List

from app.services.agent.tool_registry import ToolContext, ToolSpec, register_tool
from app.services.agent.tools._helpers import _regions

_P = "string"


async def _responsible_for(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from collections import Counter

    from sqlalchemy import select

    from app.core.config import get_config
    from app.models.commit import Commit
    from app.models.repo_commit_file import RepoCommitFile

    path = str(args.get("path") or "").strip().rstrip("/")
    if not path:
        return {"error": "path 为空"}
    if ctx.db is None or ctx.repository_id is None:
        return {"path": path, "authors": [], "source": "none"}

    await _ensure_commit_index(ctx)
    rows = (
        await ctx.db.execute(
            select(RepoCommitFile.commit_sha).where(
                RepoCommitFile.repository_id == ctx.repository_id,
                RepoCommitFile.path.like(path + "%"),
            )
        )
    ).scalars().all()
    shas = set(rows)
    if not shas:
        return {"path": path, "authors": [], "commits_scanned": 0, "source": "commit_index"}

    author_rows = (
        await ctx.db.execute(
            select(Commit.author_name).where(
                Commit.repository_id == ctx.repository_id, Commit.hash.in_(shas)
            )
        )
    ).scalars().all()
    by_author = Counter(name or "unknown" for name in author_rows)
    limit = min(max(1, int(args.get("limit") or 10)), get_config().agent.list_items_max)
    authors = [{"author": a, "commits": n} for a, n in by_author.most_common(limit)]
    return {
        "path": path,
        "authors": authors,
        "commits_scanned": len(shas),
        "source": "commit_index",
    }


async def _ensure_commit_index(ctx: ToolContext) -> None:
    """尽力保证变更图索引新鲜（独立会话，best-effort，绝不影响工具主流程）。"""
    if not ctx.repo_path or ctx.repository_id is None:
        return
    try:
        from app.models.async_db import get_async_db_context
        from app.services.repository.commit_index_service import CommitIndexService

        async with get_async_db_context() as idb:
            await CommitIndexService().ensure(idb, ctx.repository_id, ctx.repo_path)
    except Exception:  # noqa: BLE001 — 索引不可用则后续走现场 diff 兜底
        pass


async def _review_recent_changes(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config
    from app.services.repository.repository_browser_service import get_commits, get_diff

    n = min(max(1, int(args.get("n_commits") or 5)), get_config().agent.list_items_max)
    ref = str(args.get("ref") or "HEAD")
    path_filter = str(args.get("path") or "").strip()

    await _ensure_commit_index(ctx)
    hist = await get_commits(ctx.repo_path, ref=ref, page=1, per_page=n)
    commits = hist.get("commits") or []
    shas = [c["sha"] for c in commits]

    rows_by_sha: Dict[str, List[Dict[str, Any]]] = {}
    if shas and ctx.db is not None and ctx.repository_id is not None:
        from sqlalchemy import select

        from app.models.repo_commit_file import RepoCommitFile

        rows = (
            await ctx.db.execute(
                select(RepoCommitFile).where(
                    RepoCommitFile.repository_id == ctx.repository_id,
                    RepoCommitFile.commit_sha.in_(shas),
                )
            )
        ).scalars().all()
        for r in rows:
            rows_by_sha.setdefault(r.commit_sha, []).append({
                "path": r.path,
                "status": r.status,
                "additions": r.additions,
                "deletions": r.deletions,
                "ranges": json.loads(r.changed_ranges or "[]"),
            })

    out = []
    for c in commits:
        files = rows_by_sha.get(c["sha"])
        source = "commit_index"
        if not files:
            # 索引缺失/未覆盖该提交 → 现场 diff 兜底，绝不静默给空
            parents = c.get("parents") or []
            diff = await get_diff(
                ctx.repo_path, base=(parents[0] if parents else None), head=c["sha"]
            )
            files = _regions(diff.get("files") or [])
            source = "diff"
        if path_filter:
            files = [f for f in files if (f.get("path") or "").startswith(path_filter)]
        out.append({
            "sha": c["sha"],
            "message": c["message"],
            "author": (c.get("author") or {}).get("name"),
            "date": c.get("date"),
            "source": source,
            "files": files,
        })
    return {"commits": out, "truncated": False}


async def _who_changed(ctx: ToolContext, args: Dict[str, Any]) -> Dict[str, Any]:
    from app.core.config import get_config

    symbol = str(args.get("symbol") or "").strip()
    path = str(args.get("path") or "").strip()
    limit = min(max(1, int(args.get("limit") or 10)), get_config().agent.list_items_max)

    start = int(args.get("start_line") or 0)
    end = int(args.get("end_line") or 0)
    approximate = False
    if symbol:
        from app.services.search.search_service import SearchService

        result = await SearchService().find_definition(
            ctx.db, ctx.repository_id, symbol, repo_path=ctx.repo_path
        )
        hits = result.hits or []
        if not hits:
            return {"symbol": symbol, "commits": [], "source": "none"}
        hit = hits[0]
        path = hit.file
        start, end = hit.start_line, hit.end_line
        # 符号块行号取自**当前**默认分支；历史提交的行区间可能已漂移 → 近似
        approximate = True
    if not path:
        return {"error": "需提供 symbol 或 path"}

    if ctx.db is None or ctx.repository_id is None:
        return {"commits": [], "source": "none"}

    from sqlalchemy import select

    from app.models.commit import Commit
    from app.models.repo_commit_file import RepoCommitFile

    await _ensure_commit_index(ctx)

    rows = (
        await ctx.db.execute(
            select(RepoCommitFile).where(
                RepoCommitFile.repository_id == ctx.repository_id,
                RepoCommitFile.path == path,
            )
        )
    ).scalars().all()
    # 行区间重叠（删除文件无区间，跳过）；无区间参数时按文件级匹配
    matched = []
    for r in rows:
        ranges = json.loads(r.changed_ranges or "[]")
        if start and end:
            if not any(cs <= end and ce >= start for cs, ce in ranges):
                continue
        matched.append((r, ranges))

    shas = [r.commit_sha for r, _ in matched]
    meta: Dict[str, Any] = {}
    if shas:
        for c in (
            await ctx.db.execute(
                select(Commit.hash, Commit.author_name, Commit.commit_message, Commit.commit_date)
                .where(Commit.repository_id == ctx.repository_id, Commit.hash.in_(shas))
            )
        ).all():
            meta[c.hash] = {"author": c.author_name, "message": c.commit_message,
                            "date": c.commit_date.isoformat() if c.commit_date else None}

    commits = []
    for r, ranges in matched:
        m = meta.get(r.commit_sha, {})
        commits.append({
            "sha": r.commit_sha,
            "author": m.get("author"),
            "date": m.get("date"),
            "message": (m.get("message") or "").splitlines()[0] if m.get("message") else None,
            "ranges": ranges,
            "additions": r.additions,
            "deletions": r.deletions,
        })
    # 有提交元信息则按其时间倒序；缺失的回落到索引写入序
    commits.sort(key=lambda c: (c["date"] or ""), reverse=True)
    return {
        "symbol": symbol or None,
        "path": path,
        "commits": commits[:limit],
        "truncated": len(commits) > limit,
        "approximate": approximate,
        "source": "commit_index",
    }


def register() -> None:
    register_tool(ToolSpec(
        name="responsible_for",
        description=(
            "按路径（文件或目录）聚合历史提交作者，回答「这块代码谁最熟」——"
            "优先读变更图索引，缺失时尽力保鲜。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "path": {"type": _P, "description": "文件或目录路径"},
                "limit": {"type": "integer", "description": "最多返回作者数，默认 10"},
            },
            "required": ["path"],
        },
        handler=_responsible_for,
    ))
    register_tool(ToolSpec(
        name="review_recent_changes",
        description=(
            "一次拿到最近 N 个提交的改动概览（每文件状态/增删/改动行区间），"
            "把审查任务的「log→diff→read×N」压缩为一次调用。优先读变更图索引，"
            "索引缺失时现场 diff 兜底（source 标注 commit_index|diff）。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "n_commits": {"type": "integer", "description": "最近提交数，默认 5"},
                "ref": {"type": _P, "description": "起点 ref，默认 HEAD"},
                "path": {"type": _P, "description": "可选，仅某路径前缀下的改动"},
            },
        },
        handler=_review_recent_changes,
    ))
    register_tool(ToolSpec(
        name="who_changed",
        description=(
            "查某符号（按定义所在块）或某文件最近被谁在哪个提交改过——审查、追责、"
            "影响面分析一击命中。传 symbol 时行区间取自当前默认分支（历史可能漂移，"
            "结果标 approximate）。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "symbol": {"type": _P, "description": "精确符号名（与 path 二选一）"},
                "path": {"type": _P, "description": "文件路径（与 symbol 二选一）"},
                "start_line": {"type": "integer", "description": "可选，行区间起点"},
                "end_line": {"type": "integer", "description": "可选，行区间终点"},
                "limit": {"type": "integer", "description": "最多返回提交数，默认 10"},
            },
        },
        handler=_who_changed,
    ))
