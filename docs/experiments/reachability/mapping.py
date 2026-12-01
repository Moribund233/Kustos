r"""后端路由 ↔ web 调用点可达性映射（stdlib only）。

按「每个 APIRouter 实例绑定自己的 prefix，只统计挂在它上面的装饰器」建模：
- 先从 prefixes.py 读出各模块的路由前缀与 API_V1_PREFIX；
- 逐个 APIRouter 变量解析其自己的 prefix（含 f-string 前缀展开）；
- 再把每个 @<router>.<method> 装饰器挂到对应 router 的 prefix 上；
- 解析 web 侧 api.GET/POST/... 与 fetch(...) 调用，归一路径参数后匹配。

用法：python docs/experiments/reachability/mapping.py
输出：summary.csv、gaps.csv、reverse.csv 到本脚本同目录。
"""
from __future__ import annotations

import csv
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
API_DIR = ROOT / "backend" / "app" / "api" / "v1"
WEB_DIR = ROOT / "frontend" / "web" / "src"
OUT = Path(__file__).resolve().parent

METHODS = "get|post|put|patch|delete"


def route_prefixes() -> dict[str, str]:
    text = (ROOT / "backend" / "app" / "api" / "prefixes.py").read_text(encoding="utf-8")
    api_v1 = re.search(r'API_V1_PREFIX\s*=\s*["\']([^"\']+)', text).group(1)
    mapping = {"root": ""}
    for key, value in re.findall(r'["\'](\w+)["\']\s*:\s*f?["\']([^"\']+)["\']', text):
        mapping[key] = value.replace("{API_V1_PREFIX}", api_v1).replace("API_V1_PREFIX", api_v1)
    return mapping


def normalize(path: str) -> str:
    path = re.sub(r"\$\{[^}]+\}", "{}", path)
    path = re.sub(r"\{[^}]+\}", "{}", path)
    return path.rstrip("/") or "/"


def resolve_prefix(expr: str, prefixes: dict[str, str]) -> str:
    expr = expr.strip()
    m = re.search(r'get_route_prefix\(\s*["\'](\w+)["\']\s*\)', expr)
    if m:
        return prefixes.get(m.group(1), "")
    return expr.strip("\"'")


def backend_routes() -> list[tuple[str, str, str]]:
    prefixes = route_prefixes()
    routes: list[tuple[str, str, str]] = []
    for file in sorted(API_DIR.glob("*.py")):
        text = file.read_text(encoding="utf-8")
        # 变量 -> 该 router 的 prefix（无 prefix 视为根 ""）
        # 取 APIRouter( 之后一段窗口再匹配 prefix，避免 get_route_prefix("x") 里的 ')' 截断
        var_prefix: dict[str, str] = {}
        for match in re.finditer(r'(\w+)\s*=\s*APIRouter\(', text):
            var = match.group(1)
            window = text[match.end():match.end() + 400]
            gm = re.search(r'get_route_prefix\(\s*["\'](\w+)["\']\s*\)', window)
            if gm:
                var_prefix[var] = prefixes.get(gm.group(1), "")
                continue
            pm = re.search(r'prefix\s*=\s*f?["\']([^"\']*)["\']', window)
            prefix = pm.group(1) if pm else ""
            # 展开 f-string 里的 {API_V1_PREFIX}
            prefix = prefix.replace("{API_V1_PREFIX}", prefixes.get("repositories", "/api/v1").rsplit("/", 1)[0])
            var_prefix[var] = prefix

        # 每个装饰器挂到它自己的 router 变量上
        for match in re.finditer(r'@(\w+)\.(' + METHODS + r')\(\s*["\']([^"\']*)["\']', text):
            var, method, suffix = match.group(1), match.group(2).upper(), match.group(3)
            if var not in var_prefix:
                continue
            prefix = var_prefix[var]
            routes.append((
                method,
                normalize(prefix + suffix),
                f"{file.relative_to(ROOT)}:{text[:match.start()].count(chr(10)) + 1}",
            ))
    return routes


def frontend_calls() -> tuple[set[tuple[str, str]], set[str]]:
    api_calls: set[tuple[str, str]] = set()
    fetch_paths: set[str] = set()
    for file in WEB_DIR.rglob("*"):
        if file.suffix not in {".ts", ".tsx"}:
            continue
        text = file.read_text(encoding="utf-8")
        for match in re.finditer(r'api\.(GET|POST|PUT|PATCH|DELETE)\(\s*["\']([^"\']+)["\']', text):
            api_calls.add((match.group(1), normalize(match.group(2))))
        for match in re.finditer(r'fetch\(\s*[`"\']([^`"\']+)', text):
            url = match.group(1)
            if url.startswith("/"):
                fetch_paths.add(normalize(url))
    return api_calls, fetch_paths


def main() -> None:
    routes = backend_routes()
    api_calls, fetch_paths = frontend_calls()
    all_paths = {(method, path) for method, path, _ in routes}
    covered = {
        (method, path)
        for method, path, _ in routes
        if (method, path) in api_calls or path in fetch_paths
    }
    gaps = sorted((method, path, where) for method, path, where in routes if (method, path) not in covered)
    reverse = sorted(api_calls - all_paths)

    with (OUT / "summary.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["metric", "value"])
        writer.writerows([
            ("backend_routes", len(routes)),
            ("frontend_api_calls", len(api_calls)),
            ("frontend_fetch_paths", len(fetch_paths)),
            ("routes_with_frontend_call", len(covered)),
            ("routes_without_frontend_call", len(gaps)),
            ("frontend_api_calls_without_route", len(reverse)),
        ])
    with (OUT / "gaps.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["method", "path", "backend_where"])
        writer.writerows(gaps)
    with (OUT / "reverse.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["method", "path"])
        writer.writerows(reverse)
    print(
        f"routes={len(routes)} api_calls={len(api_calls)} fetch_paths={len(fetch_paths)} "
        f"covered={len(covered)} gaps={len(gaps)} reverse={len(reverse)}"
    )


if __name__ == "__main__":
    main()
