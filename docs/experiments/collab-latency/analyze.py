"""把 perf-collab.spec.ts 的 stdout 汇总成 summary.csv。"""
import csv
import re
import statistics
from pathlib import Path

HERE = Path(__file__).resolve().parent
text = (HERE / "raw.txt").read_text(encoding="utf-8")

latencies = [
    float(value)
    for _, value, _ in re.findall(r"^(lat-\d+-\d+),([\d.]+),([\d.]+)$", text, re.MULTILINE)
]
convergence = re.search(r"^CSV convergence_ms,([\d.]+)$", text, re.MULTILINE)
ordered = sorted(latencies)
p50 = ordered[int(len(ordered) * 0.5)] if ordered else 0
p95 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))] if ordered else 0

with (HERE / "summary.csv").open("w", newline="", encoding="utf-8") as fh:
    writer = csv.writer(fh)
    writer.writerow(["metric", "value"])
    writer.writerows([
        ("samples", len(latencies)),
        ("mean_remote_visible_ms", f"{statistics.mean(latencies):.2f}" if latencies else "0"),
        ("p50_remote_visible_ms", f"{p50:.2f}"),
        ("p95_remote_visible_ms", f"{p95:.2f}"),
        ("max_remote_visible_ms", f"{max(latencies):.2f}" if latencies else "0"),
        ("convergence_ms", convergence.group(1) if convergence else "NA"),
    ])
print(f"samples={len(latencies)} p50={p50:.1f} p95={p95:.1f} convergence={convergence.group(1) if convergence else 'NA'}")
