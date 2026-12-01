"""
语言聚合服务：统计仓库默认分支的文件语言分布（GitHub 风格）。

通过 pygit2 遍历默认分支 tree，按 detect_file_language 统计各语言文件数，
返回 {语言标识: 文件数}，按数量降序。用于仓库卡片/详情头部的主语言展示。
"""
from __future__ import annotations

import asyncio
import logging
from collections import Counter
from datetime import datetime, timedelta
from typing import Dict, Tuple

from app.core.config import get_config_value

logger = logging.getLogger(__name__)

# 语言分布缓存：(physical_path, branch) -> (结果, 缓存时间)
# 每次列表请求都会对所有仓库做一次全树遍历统计语言，代价高且结果短期稳定，
# 按仓库存在状态缓存的同一配置键（git.repo_exists_cache_ttl_seconds）做 TTL 缓存。
_language_cache: Dict[Tuple[str, str], Tuple[dict[str, int], datetime]] = {}
_LANGUAGE_CACHE_TTL_SECONDS = 30


def _language_cache_ttl() -> int:
    """语言分布缓存 TTL（秒）——读 git.repo_exists_cache_ttl_seconds（0 = 关闭缓存）"""
    try:
        return int(
            get_config_value("git", "repo_exists_cache_ttl_seconds", _LANGUAGE_CACHE_TTL_SECONDS)
        )
    except Exception:  # noqa: BLE001 - 配置不可用时退回默认 TTL
        return _LANGUAGE_CACHE_TTL_SECONDS


def _count_languages_sync(physical_path: str, branch: str) -> dict[str, int]:
    """
    同步遍历默认分支所有 blob，统计语言分布。

    Args:
        physical_path: 仓库物理路径
        branch: 分支名

    Returns:
        dict[str, int]: {语言标识: 文件数}，降序；失败返回空 dict
    """
    import pygit2
    from app.services.repository.repository_browser_service import (
        _recursive_tree_max_entries,
        _walk_blobs,
        detect_file_language,
    )

    try:
        repo = pygit2.Repository(physical_path)
    except Exception:
        return {}

    try:
        branch_ref = repo.branches.local.get(branch) if branch else None
        target = branch_ref if branch_ref is not None else repo.head
        commit = target.peel(pygit2.Commit)
        tree = commit.tree
    except Exception:
        return {}

    counter: Counter[str] = Counter()
    # 语言统计只需要文件名后缀，靠 _walk_blobs 递归摊平：
    # pygit2 的 Tree 没有 walk()，旧写法每次都在这里抛异常、语言分布永远是空的。
    for full_path, _size in _walk_blobs(repo, tree, "", _recursive_tree_max_entries()):
        name = full_path.rsplit("/", 1)[-1]
        if not name:
            continue
        lang = detect_file_language(name)
        if lang in ("text", "binary"):
            continue
        counter[lang] += 1
    return {k: v for k, v in counter.most_common()}


async def detect_repo_languages(physical_path: str, branch: str) -> dict[str, int]:
    """
    异步统计仓库语言分布。

    Args:
        physical_path: 仓库物理路径
        branch: 分支名

    Returns:
        dict[str, int]: {语言标识: 文件数}，降序；任何失败返回空 dict
    """
    key = (physical_path, branch)
    ttl = _language_cache_ttl()
    if ttl > 0 and key in _language_cache:
        cached, cached_time = _language_cache[key]
        if datetime.now() - cached_time < timedelta(seconds=ttl):
            # 返回副本，防止调用方修改污染缓存
            return dict(cached)
        del _language_cache[key]

    try:
        result = await asyncio.to_thread(_count_languages_sync, physical_path, branch)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"Failed to detect languages for {physical_path}: {e}")
        result = {}

    if ttl > 0:
        _language_cache[key] = (dict(result), datetime.now())
    return dict(result)