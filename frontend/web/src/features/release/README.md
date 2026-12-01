# release

仓库发布版本：列表、创建、草稿与预发布标记。

- 路由：`/releases`（仓库级；从代码页的仓库标签栏进入）
- 后端接口：`release_controller`（`GET/POST /repositories/{repo_id}/releases`）
- 路由：`/releases/:releaseNumber`（单条详情，含编辑、删除与附件管理）
- 边界：创建时后端同时打 Git 标签；删除 Release 会同时删除对应 Git 标签。
