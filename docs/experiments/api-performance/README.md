# 多用户 API 并发性能实验

## 目的

测量典型读接口在不同并发下的延迟、吞吐和错误率，作为系统扩展性数据。

## 方法

- 实例：本机 Docker compose，请求打到 `app:8000`（不经过 gateway），数据库与 Redis 为 compose 中的服务。
- 账号：e2e 夹具账号；仓库为 `e2e-live`（ID 见 `frontend/web/e2e/live/.state.json`）。
- 端点：Dashboard、仓库列表、Issue 列表、仓库树、提交列表。
- 并发：1 / 10 / 50；每格 100 个请求，重复 3 次，共 4500 个请求。
- 每格采样前做 4 轮 × 32 个请求的预热（`WARMUP_ROUNDS` / `WARMUP_REQUESTS` 可调）：预热客户端每轮换新连接、顺序请求，使连接池与各 worker 的进程内缓存进入稳态；预热样本不写入 CSV，不参与聚合。
- 指标：成功率、平均/p50/p95/p99 延迟、墙钟 QPS。
- 应用以 `--workers 4` 运行，语言探测缓存是进程内 L1，各 worker 独立填充。预热用新连接而非测量客户端的 keep-alive 池，正是为了让流量分散到各 worker；但能否均匀覆盖属概率事件，不保证每个 worker 都命中。

## 复现

先把 Windows 侧脚本同步到 WSL 镜像（测试容器挂载的是 `~/kustos/backend/tests`）：

```bash
# 用 kustos_dev 的 sync 动作，或等价的同步脚本
kustos_dev sync
```

再在 WSL 里运行，CSV 直接落到 `raw.csv`：

```bash
wsl -d Debian bash -lc "cd ~/kustos/backend && \
  BASE_URL=http://app:8000 REPO_ID=<repo-id> USERNAME=<user> PASSWORD=<pwd> \
  docker compose -p kustos --profile test run --rm --no-deps \
  -e BASE_URL -e REPO_ID -e USERNAME -e PASSWORD \
  test python /app/tests/experiment_api_perf.py" \
  > docs/experiments/api-performance/raw.csv
```

最后重算聚合：`python docs/experiments/api-performance/analyze.py`。

## 结果

见 `raw.csv`（每个端点 × 并发 × 重复一行）与 `summary.csv`（按端点 × 并发聚合，取 3 次重复测量轮的均值；预热样本不入表）。

| 端点 | 并发 1 p50 / QPS | 并发 10 p50 / QPS | 并发 50 p50 / QPS |
|---|---|---|---|
| dashboard | 18.3 ms / 51 | 58.0 ms / 135 | 215.2 ms / 132 |
| repositories | 10.8 ms / 91 | 47.5 ms / 178 | 166.5 ms / 189 |
| issues | 15.7 ms / 61 | 45.1 ms / 175 | 154.3 ms / 200 |
| tree | 8.6 ms / 115 | 25.1 ms / 299 | 123.3 ms / 233 |
| commits | 11.1 ms / 89 | 33.6 ms / 227 | 119.7 ms / 254 |

解读：

- 全部 15 个格子的成功率均为 100%，数据稳定，可横向对比。
- `dashboard` 是最慢端点：并发 50 时 p50 约 215 ms、p95 约 397 ms，吞吐从并发 10 的 135 QPS 到并发 50 的 132 QPS 几乎不再增长。这与 `get_user_dashboard` 串行扇出约 7 个查询的实现一致，是当前读路径的主要瓶颈。
- `repositories` / `issues` / `tree` / `commits` 的 QPS 随并发持续上升（并发 50 分别约 189 / 200 / 233 / 254），说明框架与数据库通用能力不是瓶颈。
- 语言分布缓存是进程内 L1（各 worker 独立），worker 重启或分支变更后首次访问会触发一次性全树遍历。若需消除该冷启动开销，可把缓存换到共享存储（如 Redis），或在启动/分支变更时预热。

## 注意

- 所有端点统一采用 100 请求 × 3 次重复测量的口径，可直接横向对比；每格另有 4×32 预热请求，不写入 CSV。
- 预热流量用新连接顺序请求，以降低连接复用把负载集中到少数 worker 的概率，但不保证每个 worker 都被覆盖；结论针对稳态表现。
- 本实验只测 5 个读接口、单仓库、固定 100 请求/格，未改变仓库数量或单仓库树大小；`repositories` 的代价是「仓库数 × 单仓库树大小」的函数，规模化结论需另做维度实验。
