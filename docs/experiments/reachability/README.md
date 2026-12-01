# 后端能力可达性映射实验

## 目的

量化“后端已实现但 web 没有入口”的比例，作为系统完整性评估数据。

## 方法

- 静态解析 `backend/app/api/v1/**/*.py` 的 `@router.<method>` 装饰器，用 `backend/app/api/prefixes.py` 解析路由前缀。
- 每个 `APIRouter` 实例绑定自己的 prefix，只统计挂在它上面的装饰器，并展开 `f"{API_V1_PREFIX}/..."` 前缀。
- 解析 `frontend/web/src/**/*.{ts,tsx}` 的 `api.GET/POST/...` 与 `fetch(...)` 调用；把 `{param}` 与 `${var}` 归一成 `{}` 后匹配。
- `fetch(...)` 无法从正则可靠判断 HTTP 方法，因此只用于判定“路径被访问”，不计入精确方法匹配；`reverse.csv` 只列精确 `api.*` 调用中找不到对应路由的项。

## 复现

```bash
python docs/experiments/reachability/mapping.py
```

## 结果

见 `summary.csv` / `gaps.csv` / `reverse.csv`。本次：后端 284 条路由，web 170 个精确 `api.*` 调用 + 4 个 fetch 路径；174 条路由有前端调用，110 条没有，0 个精确调用未找到对应路由（即前端 `api.*` 调用全部能在后端找到对应路由）。

## 注意

静态正则会漏掉模板字符串拼接、动态路径 helper 和跨包调用，也会把内部接口、桌面端专用接口算进缺口。应把 `gaps.csv` 人工分类后再报最终覆盖率，不能直接用 174/284 作为结论。
