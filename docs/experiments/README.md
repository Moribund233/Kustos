# 实验记录

本目录汇集 4 组实验：协作传播延迟（`collab-latency/`）、后端能力可达性（`reachability/`）、
多用户 API 并发性能（`api-performance/`）、漏洞验证（`security-verification/`）。
每个子目录自带 `README.md`（目的/方法/复现/结果）、原始数据和可重跑的分析脚本。

## 内容与方法

- **collab-latency**：双用户协作场景下，远端可见延迟与 CRDT 收敛时间。10 次采样，用 `analyze.py` 聚合 p50/p95。
- **reachability**：静态解析后端 `@router.<method>` 装饰器与前端 `api.*` / `fetch(...)` 调用，量化前端入口覆盖情况。用 `mapping.py` 生成 `summary.csv` / `gaps.csv` / `reverse.csv`。
- **api-performance**：5 个读接口在并发 1/10/50 下的延迟、吞吐与错误率，每格 100 请求 × 3 次重复，统一口径。用 `analyze.py` 聚合 `summary.csv`。
- **security-verification**：审计发现的 5 个安全问题（2 动态、3 静态）的验证方式、结果记录与当前防护说明。

## 结果概览

| 实验 | 复现状态 | 数据可信度 | 备注 |
|---|---|---|---|
| collab-latency | 分析脚本复现 | 中 | 仅 10 次采样，建议提至 30+ 并报置信区间 |
| reachability | 脚本复现 | 中 | 静态正则有局限，`gaps.csv` 需人工分类后再报覆盖率 |
| api-performance | 脚本复现 + HTTP 采样 | 高 | 5 端点统一 100×3 口径；高并发 `repositories` 含失败请求 |
| security-verification | 动态 2 项重放 + 静态 3 项源码核对 | 高（代码路径缺失）/ 中（端到端利用） | 详见子目录 README |

## 复现说明

- 三个确定性分析脚本（`collab-latency/analyze.py`、`reachability/mapping.py`、`api-performance/analyze.py`）
  均可直接重跑，产物与仓库内 CSV 一致。
- 动态安全检测与 API 性能采样依赖存活的 compose 栈与 e2e 夹具账号，按各子目录 README 的命令执行。
- 静态安全检测脚本 `verify_vulns.py` 依赖容器内 `/app` 挂载路径与 `httpx`，需在 test 容器中运行。
