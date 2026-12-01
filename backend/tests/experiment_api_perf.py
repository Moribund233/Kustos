"""API 并发性能实验：输出 CSV 到 stdout，供 docs/experiments 收集。

在 WSL 测试容器里运行（那里有 httpx）：
    docker compose -p kustos --profile test run --rm --no-deps test \
        python /app/tests/experiment_api_perf.py

环境变量 BASE_URL / REPO_ID / USERNAME / PASSWORD 由调用方给出。
WARMUP_ROUNDS / WARMUP_REQUESTS 控制每格测量前的顺序预热（默认 4 轮 × 32 请求），
预热样本不计入 CSV。
"""
import asyncio
import csv
import os
import statistics
import sys
import time

import httpx

BASE_URL = os.environ.get("BASE_URL", "http://app:8000").rstrip("/")
REPO_ID = os.environ["REPO_ID"]
USERNAME = os.environ["USERNAME"]
PASSWORD = os.environ["PASSWORD"]

ENDPOINTS = [
    ("dashboard", "/api/v1/users/me/dashboard"),
    ("repositories", "/api/v1/repositories"),
    ("issues", f"/api/v1/repositories/{REPO_ID}/issues?page=1&limit=20"),
    ("tree", f"/api/v1/repositories/{REPO_ID}/tree?ref=main"),
    ("commits", f"/api/v1/repositories/{REPO_ID}/commits?limit=20"),
]
SELECTED = os.environ.get("ENDPOINTS")
if SELECTED:
    wanted = set(SELECTED.split(","))
    ENDPOINTS = [endpoint for endpoint in ENDPOINTS if endpoint[0] in wanted]
CONCURRENCY = [int(x) for x in os.environ.get("CONCURRENCY", "1,10,50").split(",")]
TOTAL = int(os.environ.get("TOTAL", "100"))
REPEATS = int(os.environ.get("REPEATS", "3"))
WARMUP_ROUNDS = int(os.environ.get("WARMUP_ROUNDS", "4"))
WARMUP_REQUESTS = int(os.environ.get("WARMUP_REQUESTS", "32"))


async def login(client: httpx.AsyncClient) -> str:
    res = await client.post(
        f"{BASE_URL}/api/v1/auth/login",
        json={"username": USERNAME, "password": PASSWORD},
    )
    res.raise_for_status()
    return res.json()["token"]


async def one_request(client: httpx.AsyncClient, url: str, headers: dict) -> tuple[float, int]:
    start = time.perf_counter()
    try:
        res = await client.get(url, headers=headers)
        status = res.status_code
    except Exception:
        status = 0
    return (time.perf_counter() - start) * 1000, status


async def run_batch(client: httpx.AsyncClient, url: str, headers: dict, concurrency: int) -> list[tuple[float, int]]:
    results: list[tuple[float, int]] = []
    for offset in range(0, TOTAL, concurrency):
        batch = [one_request(client, url, headers) for _ in range(min(concurrency, TOTAL - offset))]
        results.extend(await asyncio.gather(*batch))
    return results


def percentile(values: list[float], p: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    idx = min(len(ordered) - 1, int(len(ordered) * p))
    return ordered[idx]


async def warmup(url: str, headers: dict) -> None:
    """预热：每轮新建连接、顺序请求，让各 worker 都填充进程内缓存。

    不复用测量客户端的 keep-alive 连接池：连接复用可能让预热流量只命中少数
    worker，使另一部分 worker 的首个测量请求仍走冷缓存。预热结果不写入 CSV。
    """
    for _ in range(WARMUP_ROUNDS):
        limits = httpx.Limits(max_connections=1, max_keepalive_connections=0)
        async with httpx.AsyncClient(limits=limits, timeout=30.0) as client:
            for _ in range(WARMUP_REQUESTS):
                await one_request(client, url, headers)


async def main() -> None:
    limits = httpx.Limits(max_connections=max(CONCURRENCY), max_keepalive_connections=max(CONCURRENCY))
    async with httpx.AsyncClient(limits=limits, timeout=30.0) as client:
        token = await login(client)
        print("login ok", file=sys.stderr, flush=True)
        headers = {"Authorization": f"Bearer {token}"}
        writer = csv.writer(sys.stdout, lineterminator="\n")
        writer.writerow([
            "endpoint", "concurrency", "repeat", "total", "success", "failed",
            "success_rate", "mean_ms", "p50_ms", "p95_ms", "p99_ms", "wall_s", "real_qps",
        ])
        for name, path in ENDPOINTS:
            url = f"{BASE_URL}{path}"
            print(f"endpoint {name}", file=sys.stderr, flush=True)
            for concurrency in CONCURRENCY:
                await warmup(url, headers)
                for repeat in range(1, REPEATS + 1):
                    wall_start = time.perf_counter()
                    results = await run_batch(client, url, headers, concurrency)
                    wall = time.perf_counter() - wall_start
                    latencies = [ms for ms, status in results if 200 <= status < 300]
                    success = len(latencies)
                    writer.writerow([
                        name, concurrency, repeat, len(results), success, len(results) - success,
                        f"{success / len(results):.4f}" if results else "0",
                        f"{statistics.mean(latencies):.2f}" if latencies else "0",
                        f"{percentile(latencies, 0.50):.2f}" if latencies else "0",
                        f"{percentile(latencies, 0.95):.2f}" if latencies else "0",
                        f"{percentile(latencies, 0.99):.2f}" if latencies else "0",
                        f"{wall:.3f}",
                        f"{len(results) / wall:.2f}" if wall else "0",
                    ])
                    sys.stdout.flush()


if __name__ == "__main__":
    asyncio.run(main())
