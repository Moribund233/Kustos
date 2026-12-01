"""语言分布统计测试。

历史缺陷：`language_service` 曾用 `tree.walk()`，而 pygit2 的 Tree 没有这个方法
（只有 Repository.walk() 走提交历史），异常被 try/except 吞掉，语言分布永远是空。
这里锁死递归摊平后的统计结果。
"""

import os
import tempfile

import pygit2
import pytest

from app.services.repository import language_service
from app.services.repository.language_service import detect_repo_languages


def _nest(files: dict[str, str]) -> dict:
    """把 {"a/b.py": "x"} 折叠成 {"a": {"b.py": "x"}}，避免同名目录互相覆盖。"""
    root: dict = {}
    for path, content in files.items():
        parts = path.split("/")
        node = root
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = content
    return root


def _write_tree(repo: pygit2.Repository, node: dict) -> str:
    """按嵌套字典递归写出 tree 对象，返回根 tree oid。"""
    builder = repo.TreeBuilder()
    for name, value in node.items():
        if isinstance(value, dict):
            builder.insert(name, _write_tree(repo, value), pygit2.GIT_FILEMODE_TREE)
        else:
            builder.insert(name, repo.create_blob(value.encode()), pygit2.GIT_FILEMODE_BLOB)
    return builder.write()


def _build_repo(tmpdir: str, files: dict[str, str]) -> str:
    """按 {路径: 内容} 建一个 bare 仓库（HEAD 指向 main），返回物理路径。"""
    repo_path = os.path.join(tmpdir, "lang_repo.git")
    os.makedirs(repo_path, exist_ok=True)
    repo = pygit2.init_repository(repo_path, bare=True)

    tree_oid = _write_tree(repo, _nest(files))
    signature = pygit2.Signature("Test", "test@example.com")
    commit = repo.create_commit(None, signature, signature, "init", tree_oid, [])
    repo.create_reference("refs/heads/main", commit)
    # HEAD 默认指向 refs/heads/master，不显式设置的话 revparse_single("HEAD") 会 KeyError
    repo.set_head("refs/heads/main")
    return repo_path


@pytest.mark.asyncio
async def test_detect_repo_languages_walks_nested_directories():
    """深层目录里的文件也要被统计到（旧实现连根层都不会遍历）"""
    with tempfile.TemporaryDirectory() as tmpdir:
        repo_path = _build_repo(
            tmpdir,
            {
                "README.md": "# t",
                "src/main.py": "print(1)",
                "src/deep/util.py": "x = 1",
                "web/app.tsx": "export {}",
            },
        )
        result = await detect_repo_languages(repo_path, "main")

        assert result.get("python") == 2
        assert result.get("typescript") == 1
        assert result.get("markdown") == 1


@pytest.mark.asyncio
async def test_detect_repo_languages_missing_repo_returns_empty():
    """不存在的仓库返回空 dict，而不是抛异常"""
    result = await detect_repo_languages("/non/existent/repo.git", "main")
    assert result == {}


@pytest.mark.asyncio
async def test_detect_repo_languages_unknown_branch_falls_back_to_head():
    """分支名不存在时回落到 HEAD，不报错"""
    with tempfile.TemporaryDirectory() as tmpdir:
        repo_path = _build_repo(tmpdir, {"src/main.py": "print(1)"})
        result = await detect_repo_languages(repo_path, "no-such-branch")
        assert result.get("python") == 1


@pytest.mark.asyncio
async def test_detect_repo_languages_caches_by_path_and_branch(monkeypatch):
    """相同 (path, branch) 命中缓存，磁盘遍历只跑一次；不同分支分别统计。"""
    calls = []

    def _fake_sync(path, branch):
        calls.append((path, branch))
        return {"python": 1}

    monkeypatch.setattr(language_service, "_count_languages_sync", _fake_sync)
    language_service._language_cache.clear()

    first = await detect_repo_languages("/repo.git", "main")
    second = await detect_repo_languages("/repo.git", "main")
    other_branch = await detect_repo_languages("/repo.git", "dev")
    other_path = await detect_repo_languages("/other.git", "main")

    assert first == second == other_branch == other_path == {"python": 1}
    assert calls == [("/repo.git", "main"), ("/repo.git", "dev"), ("/other.git", "main")]


@pytest.mark.asyncio
async def test_detect_repo_languages_cache_returns_copy(monkeypatch):
    """缓存返回副本，调用方修改不会污染后续命中结果。"""
    monkeypatch.setattr(
        language_service, "_count_languages_sync", lambda path, branch: {"python": 1}
    )
    language_service._language_cache.clear()

    first = await detect_repo_languages("/repo.git", "main")
    first["python"] = 999
    second = await detect_repo_languages("/repo.git", "main")

    assert second == {"python": 1}
