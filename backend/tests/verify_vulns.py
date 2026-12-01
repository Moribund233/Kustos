"""漏洞验证脚本：动态探测 + 静态代码路径确认，输出 CSV 到 stdout。

在 WSL 测试容器里运行（源码已挂载到 /app）：
    docker compose -p kustos --profile test run --rm --no-deps \
        test python /app/tests/verify_vulns.py > docs/experiments/security-verification/results.csv
"""
import csv
import os
import sys
from pathlib import Path

import httpx

BASE_URL = os.environ.get("BASE_URL", "http://kustos-gateway:8000").rstrip("/")
APP = Path("/app")


def line_of(text: str, marker: str) -> int:
    return text[: text.index(marker)].count("\n") + 1


def function_body(text: str, marker: str) -> tuple[str, int]:
    """取 marker 起整个函数体，到下一个顶层 def/class/装饰器为止。

    用语法边界而非固定字符窗口，避免函数体变长后关键调用被截在窗口外。
    """
    lines = text.splitlines(keepends=True)
    start = next(i for i, line in enumerate(lines) if line.startswith(marker))
    end = len(lines)
    for i in range(start + 1, len(lines)):
        line = lines[i]
        if line and not line[0].isspace() and (
            line.startswith("def ")
            or line.startswith("async def ")
            or line.startswith("class ")
            or line.startswith("@")
        ):
            end = i
            break
    return "".join(lines[start:end]), start + 1


def dynamic_rate_limit() -> tuple[str, str]:
    statuses = []
    with httpx.Client(base_url=BASE_URL, timeout=10.0) as client:
        for _ in range(20):
            res = client.post(
                "/api/v1/auth/login",
                json={"username": "definitely-not-a-user", "password": "wrong"},
            )
            statuses.append(res.status_code)
    limited = statuses.count(429)
    result = "VULNERABLE" if limited == 0 else "NOT_VULNERABLE"
    return result, f"20 failed logins -> statuses={sorted(set(statuses))}, 429_count={limited}"


def dynamic_cors() -> tuple[str, str]:
    origin = "https://evil.example"
    with httpx.Client(base_url=BASE_URL, timeout=10.0) as client:
        # 用真实存在的 /health（根路由），不要在 404 死路径上探测 CORS：
        # 404 的响应头由错误页生成，不能代表正常 API 的跨源策略。
        res = client.get("/health", headers={"Origin": origin})
    allow = res.headers.get("access-control-allow-origin", "")
    creds = res.headers.get("access-control-allow-credentials", "")
    result = "VULNERABLE" if allow == origin and creds == "true" else "NOT_VULNERABLE"
    return result, (
        f"GET /health status={res.status_code} Origin={origin} -> "
        f"allow-origin={allow!r}, allow-credentials={creds!r}"
    )


def static_reset_sessions() -> tuple[str, str]:
    path = APP / "app/services/auth/email_token_service.py"
    text = path.read_text(encoding="utf-8")
    body, line = function_body(text, "async def reset_password")
    has_revoke = "revoke_family" in body or "revoke_token" in body
    result = "NOT_VULNERABLE" if has_revoke else "VULNERABLE"
    evidence = (
        f"email_token_service.py:{line} reset_password body "
        + ("revokes login families" if has_revoke else "has no revoke call")
    )
    return result, evidence


def static_attachment_membership() -> tuple[str, str]:
    path = APP / "app/api/v1/room_controller.py"
    text = path.read_text(encoding="utf-8")
    upload, upload_line = function_body(text, "async def upload_room_attachment")
    download, download_line = function_body(text, "async def download_room_attachment")
    upload_checks = "get_members" in upload and "member_ids" in upload
    download_checks = "get_members" in download or "member_ids" in download
    result = "VULNERABLE" if upload_checks and not download_checks else "NOT_VULNERABLE"
    evidence = (
        f"upload:{upload_line} checks membership={upload_checks}; "
        f"download:{download_line} checks membership={download_checks}"
    )
    return result, evidence


def static_webhook_rebinding() -> tuple[str, str]:
    path = APP / "app/services/integration/webhook_service.py"
    text = path.read_text(encoding="utf-8")
    # 带左括号精确匹配，避免误命中 _deliver_webhook_async。
    body, line = function_body(text, "async def _deliver_webhook(")
    send_at = body.find("async with httpx.AsyncClient")
    send_line = line + body[:send_at].count("\n") if send_at >= 0 else line
    # 必须在发送之前重新校验；出现在发送之后不算防护。
    revalidates = (
        send_at > 0 and "validate_outbound_url" in body[:send_at]
    )
    result = "NOT_VULNERABLE" if revalidates else "VULNERABLE"
    evidence = (
        f"webhook_service.py:{send_line} delivery "
        + ("re-validates URL before send" if revalidates else "does not re-validate the resolved IP")
    )
    return result, evidence


def main() -> None:
    checks = [
        ("rate_limit", "dynamic", dynamic_rate_limit),
        ("cors_reflection", "dynamic", dynamic_cors),
        ("password_reset_sessions", "static", static_reset_sessions),
        ("attachment_membership", "static", static_attachment_membership),
        ("webhook_dns_rebinding", "static", static_webhook_rebinding),
    ]
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["finding", "check_type", "result", "evidence"])
    for name, kind, fn in checks:
        try:
            result, evidence = fn()
        except Exception as exc:  # noqa: BLE001 - report the failure as evidence
            result, evidence = "ERROR", f"{type(exc).__name__}: {exc}"
        writer.writerow([name, kind, result, evidence])
        sys.stdout.flush()


if __name__ == "__main__":
    main()
