"""工具实现共享的结果整形与夹取辅助。"""
from __future__ import annotations

from typing import Any


def _trim_list(data: Any, key: str) -> Dict[str, Any]:
    if not isinstance(data, dict):
        return {"items": data}
    items = data.get(key)
    if items is None:
        items = data.get("items") or data.get("results") or []
    return {"items": items, "total": data.get("total")}


def _regions(files):
    """把 ``_serialize_diff`` 的文件列表压成「结论+指针」：文件级统计 + 新侧改动行区间。"""
    out = []
    for f in files or []:
        ranges = []
        for h in f.get("hunks") or []:
            start = int(h.get("new_start") or 0)
            lines = int(h.get("new_lines") or 0)
            if start > 0 and lines > 0:
                ranges.append([start, start + lines - 1])
        out.append({
            "path": f.get("new_path") or f.get("old_path"),
            "status": f.get("status"),
            "additions": f.get("additions", 0),
            "deletions": f.get("deletions", 0),
            "ranges": ranges,
        })
    return out


def _render_patch(files, limit: int):
    """把文件列表渲染为有界 unified patch 文本（默认不返回正文，仅在显式请求时）。"""
    parts = []
    for f in files or []:
        old = f.get("old_path") or ""
        new = f.get("new_path") or ""
        parts.append(f"diff --git a/{old} b/{new}")
        for h in f.get("hunks") or []:
            parts.append(
                f"@@ -{h.get('old_start')},{h.get('old_lines')} "
                f"+{h.get('new_start')},{h.get('new_lines')} @@"
            )
            for ln in h.get("lines") or []:
                origin = ln.get("origin") or " "
                content = (ln.get("content") or "").rstrip("\n")
                parts.append(f"{origin}{content}")
    return _clamp_text("\n".join(parts), limit)


def _clamp_text(text: str, limit: int) -> tuple:
    """按字符上限夹取文本，返回 ``(文本, 是否截断)``。"""
    if limit > 0 and len(text) > limit:
        return text[:limit], True
    return text, False
