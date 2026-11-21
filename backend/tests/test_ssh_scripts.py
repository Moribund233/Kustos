"""SSH 侧脚本硬化回归锚点（静态配置断言）

Git over SSH 的两个脚本跑在 sshd 容器里，不在应用进程内，因此用静态断言固化：

1. ``docker/ssh/git-shell-wrapper``：**不使用 eval**，只放行
   git-upload-pack / git-receive-pack / git-upload-archive 三个服务端命令，
   且拒绝绝对路径与 ``..`` 穿越；
2. ``docker/ssh/authorized_keys_query.py``：DSN 取自 sshd 环境
   （``KUSTOS_DB_URL``）或启动时落盘的 0600 文件，**脚本内不含硬编码凭据**。

断言对象是仓库文件本身（测试容器把仓库 ``docker/`` 挂到 ``/app/docker``）。
"""
import re
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[1]
_WRAPPER = _REPO_ROOT / "docker/ssh/git-shell-wrapper"
_KEY_QUERY = _REPO_ROOT / "docker/ssh/authorized_keys_query.py"
_SSH_DOCKERFILE = _REPO_ROOT / "docker/ssh/Dockerfile"


@pytest.fixture(scope="module")
def wrapper_source() -> str:
    return _WRAPPER.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def key_query_source() -> str:
    return _KEY_QUERY.read_text(encoding="utf-8")


class TestGitShellWrapper:
    def test_no_eval(self, wrapper_source: str):
        """eval 会把客户端命令交给 shell 求值——命令注入面必须为零"""
        assert not re.search(r"^\s*eval\b", wrapper_source, re.MULTILINE)

    def test_only_allowed_services(self, wrapper_source: str):
        """白名单必须覆盖三个 git 服务端命令，且没有兜底放行"""
        for service in ("git-upload-pack", "git-receive-pack", "git-upload-archive"):
            assert service in wrapper_source, f"白名单缺少 {service}"
        # 白名单分支后必须拒绝未知服务（`exec ... "$service"` 之前有 deny 分支）
        assert "command not allowed" in wrapper_source

    def test_rejects_path_traversal(self, wrapper_source: str):
        """仓库参数必须挡在 GIT_PROJECT_ROOT 内"""
        assert "*..*" in wrapper_source, "未拒绝 .. 段（可越出 GIT_PROJECT_ROOT）"
        assert "invalid repository path" in wrapper_source

    def test_execs_absolute_binary(self, wrapper_source: str):
        """最终 exec 的二进制来自固定目录，不拼客户端可控前缀"""
        assert re.search(r'exec "\$GIT_BIN_DIR/\$service"', wrapper_source), (
            "exec 未走 GIT_BIN_DIR/$service（服务名已过白名单）"
        )


class TestAuthorizedKeysQuery:
    def test_dsn_not_hardcoded(self, key_query_source: str):
        """不得出现硬编码 DSN / 明文口令"""
        assert "password=" not in key_query_source, "脚本内出现硬编码 DSN 口令"
        assert "Kustos_2024" not in key_query_source

    def test_dsn_from_env_or_file(self, key_query_source: str):
        """DSN 来源：环境变量优先，其次启动时落盘的 0600 文件"""
        assert 'os.environ.get("KUSTOS_DB_URL"' in key_query_source
        assert "/opt/kustos/sshd.db" in key_query_source

    def test_fail_closed(self, key_query_source: str):
        """读不到 DSN 时返回非零（sshd 视作无授权键），而不是静默放行"""
        assert re.search(r"return\s+1", key_query_source)
        assert "SystemExit(main())" in key_query_source

    def test_dsn_file_written_by_entrypoint(self):
        """容器启动时必须把 KUSTOS_DB_URL 落成 sshd.db（否则脚本回退路径失效）"""
        dockerfile = _SSH_DOCKERFILE.read_text(encoding="utf-8")
        assert "/opt/kustos/sshd.db" in dockerfile
        assert "${KUSTOS_DB_URL:-}" in dockerfile
