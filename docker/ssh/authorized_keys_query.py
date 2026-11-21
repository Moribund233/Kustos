#!/usr/bin/env python3
"""SSH AuthorizedKeysCommand —— 从 Kustos 库读取全部 SSH 公钥。

sshd 执行 AuthorizedKeysCommand 时**不继承** sshd 进程的完整环境（只给最小
环境），因此 DSN 不能直接靠 ``KUSTOS_DB_URL`` 环境变量传进来。容器启动
（见 ``docker/ssh/Dockerfile`` 的 CMD）会先把该变量落成
``/opt/kustos/sshd.db``（0600、属主 git），本脚本优先读环境变量、退回读文件。

两者都缺时 fail-closed：打印错误并返回非零退出码，sshd 视作「无授权键」。
脚本内不留任何硬编码凭据。
"""
import os
import sys

import psycopg2

#: 启动时落盘的 DSN 文件（无环境变量时的回退来源）
_DEFAULT_DSN_FILE = "/opt/kustos/sshd.db"


def db_url() -> str:
    """取 DSN：环境变量优先，其次启动时生成的 0600 文件；都缺即报错"""
    dsn = os.environ.get("KUSTOS_DB_URL", "").strip()
    if dsn:
        return dsn
    path = os.environ.get("KUSTOS_DB_URL_FILE", _DEFAULT_DSN_FILE)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            dsn = fh.read().strip()
    except OSError as exc:
        raise RuntimeError(
            f"no DSN: KUSTOS_DB_URL unset and cannot read {path} ({exc})"
        ) from exc
    if not dsn:
        raise RuntimeError(f"no DSN: {path} is empty")
    return dsn


def get_all_keys() -> list:
    """查询全部公钥（按创建时间升序，保持 sshd 的顺序语义）"""
    conn = psycopg2.connect(db_url(), connect_timeout=5)
    try:
        cur = conn.cursor()
        try:
            cur.execute("SELECT public_key FROM ssh_keys ORDER BY created_at")
            return [row[0] for row in cur.fetchall()]
        finally:
            cur.close()
    finally:
        conn.close()


def main() -> int:
    try:
        keys = get_all_keys()
    except Exception as exc:  # 查询失败 → fail-closed（非零退出码，不输出公钥）
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    for key in keys:
        print(key)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
