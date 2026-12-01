"""把 api-performance/raw.csv 按端点 × 并发聚合到 summary.csv。"""
import csv
import statistics
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
rows = list(csv.DictReader((HERE / "raw.csv").open(encoding="utf-8")))
groups: dict[tuple[str, str], list[dict[str, str]]] = defaultdict(list)
for row in rows:
    groups[(row["endpoint"], row["con"] if "con" in row else row["concurrency"])].append(row)

with (HERE / "summary.csv").open("w", newline="", encoding="utf-8") as fh:
    writer = csv.writer(fh)
    writer.writerow([
        "endpoint", "concurrency", "runs", "mean_success_rate",
        "mean_p50_ms", "mean_p95_ms", "mean_p99_ms", "mean_real_qps",
    ])
    for (endpoint, concurrency), items in sorted(groups.items()):
        def avg(key: str) -> float:
            return statistics.mean(float(item[key]) for item in items)
        writer.writerow([
            endpoint, concurrency, len(items),
            f"{avg('success_rate'):.4f}",
            f"{avg('p50_ms'):.2f}",
            f"{avg('p95_ms'):.2f}",
            f"{avg('p99_ms'):.2f}",
            f"{avg('real_qps'):.2f}",
        ])
print(f"groups={len(groups)} rows={len(rows)}")
