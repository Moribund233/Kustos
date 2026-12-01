# 实时协作传播延迟实验

## 目的

测量两个用户同时编辑同一文档时，一方输入到另一方可见的时间，以及并发插入后两端收敛的时间。

## 方法

- 实例：本机 Docker compose（gateway 8000、app、Postgres、Redis、collab 网关），浏览器为 Playwright 自带 Edge。
- 夹具：`frontend/web/e2e/live/bootstrap.py` 创建的 `e2e_editor/e2e-live` 与 `docs/notes.md`。
- 步骤：两端进入同一文档的协作模式；一端连续输入 10 个标记，记录“最后一次按键结束 → 对方 DOM 出现该标记”的时间；再两端并发插入不同标记，轮询两端规范化文本相等，记录收敛时间。
- 重复：本次 10 次延迟采样 + 1 次收敛采样。样本量偏小，若要得到稳定结论建议把采样数提高到 30 次以上并报告置信区间。

## 复现

```bash
KUSTOS_E2E_BASE_URL=http://127.0.0.1:8000 \
  pnpm --filter @kustos/web exec playwright test \
  --config playwright.live.config.ts e2e/live/perf-collab.spec.ts \
  > docs/experiments/collab-latency/raw.txt
python docs/experiments/collab-latency/analyze.py
```

## 结果

见 `summary.csv`。本次：远端可见延迟 p50 8.7 ms、p95 33.7 ms、最大 33.7 ms；并发插入收敛 384.7 ms。

## 解释

延迟主要是 WebSocket 帧往返与 CodeMirror 渲染，不含输入时间（输入耗时单独记录为 `typing_ms`）。收敛时间包含两次按键的间隔与 CRDT 合并，不能与单帧传播延迟直接比较。
