"""
编排组件状态服务测试

用 httpx.MockTransport 模拟只读 Docker Engine API，覆盖：
- 正常获取组件状态（健康/重启次数/退出码/运行时长/排序）
- daemon 不可用时优雅降级 available=false
- compose 项目名自动探测
- 探测失败时回退到容器名前缀过滤
- 一次性容器（compose run 产物）与测试专用容器不计入组件
"""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.services.platform import orchestration_service as orch


def _client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="http://docker",
        transport=httpx.MockTransport(handler),
    )


def _container(cid, name, service, state, status, oneoff="False"):
    return {
        "Id": cid,
        "Names": [f"/{name}"],
        "Image": f"{name}:latest",
        "State": state,
        "Status": status,
        "Labels": {
            "com.docker.compose.service": service,
            "com.docker.compose.project": "kustos",
            "com.docker.compose.oneoff": oneoff,
        },
    }


@pytest.mark.asyncio
async def test_get_components_success(monkeypatch):
    monkeypatch.setenv("KUSTOS_COMPOSE_PROJECT", "kustos")
    started = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/json":
            return httpx.Response(200, json=[
                _container("appid", "kustos-app", "app", "running", "Up 1 hour (healthy)"),
                _container("redisid", "kustos-redis", "redis", "exited", "Exited (0) 5 min ago"),
            ])
        if path == "/containers/appid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "running", "Health": {"Status": "healthy"},
                          "StartedAt": started, "ExitCode": 0},
            })
        if path == "/containers/redisid/json":
            return httpx.Response(200, json={
                "RestartCount": 2,
                "State": {"Status": "exited", "StartedAt": started, "ExitCode": 0},
            })
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert result["available"] is True
    assert result["project"] == "kustos"
    services = [c["service"] for c in result["components"]]
    assert services == ["app", "redis"]  # 按 COMPONENT_ORDER 排序

    app = result["components"][0]
    assert app["health"] == "healthy"
    assert app["running"] is True
    assert app["uptime_seconds"] and app["uptime_seconds"] >= 3500
    assert app["restart_count"] == 0
    assert app["label"] == "后端 (FastAPI)"

    redis = result["components"][1]
    assert redis["running"] is False
    assert redis["restart_count"] == 2
    assert redis["exit_code"] == 0

    assert result["summary"] == {
        "total": 2, "running": 1, "stopped": 1,
        "healthy": 1, "unhealthy": 0, "starting": 0,
    }


@pytest.mark.asyncio
async def test_get_components_unavailable(monkeypatch):
    monkeypatch.setenv("KUSTOS_COMPOSE_PROJECT", "kustos")

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("cannot connect to docker proxy")

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert result["available"] is False
    assert result["components"] == []
    assert result["reason"]
    assert result["summary"]["total"] == 0


@pytest.mark.asyncio
async def test_detect_project_from_self_labels(monkeypatch):
    monkeypatch.delenv("KUSTOS_COMPOSE_PROJECT", raising=False)
    monkeypatch.setattr(orch.socket, "gethostname", lambda: "self123")

    seen_filters = {}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/self123/json":
            return httpx.Response(200, json={
                "Config": {"Labels": {"com.docker.compose.project": "kustos"}}
            })
        if path == "/containers/json":
            seen_filters.update(json.loads(request.url.params["filters"]))
            return httpx.Response(200, json=[
                _container("appid", "kustos-app", "app", "running", "Up")
            ])
        if path == "/containers/appid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "running", "StartedAt": None, "ExitCode": 0},
            })
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert result["available"] is True
    assert result["project"] == "kustos"
    assert seen_filters.get("label") == ["com.docker.compose.project=kustos"]


@pytest.mark.asyncio
async def test_project_detect_failure_falls_back_to_name_prefix(monkeypatch):
    monkeypatch.delenv("KUSTOS_COMPOSE_PROJECT", raising=False)
    monkeypatch.setattr(orch.socket, "gethostname", lambda: "self123")

    seen_filters = {}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/self123/json":
            return httpx.Response(404)
        if path == "/containers/json":
            seen_filters.update(json.loads(request.url.params["filters"]))
            return httpx.Response(200, json=[])
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert result["available"] is True
    assert result["project"] is None
    assert result["components"] == []
    assert seen_filters.get("name") == ["kustos-"]


@pytest.mark.asyncio
async def test_oneoff_containers_are_not_components(monkeypatch):
    """`compose run` 留下的一次性容器是历史作业，不是常驻组件。

    未清理的 run 产物会永远停在 exited，若把它当组件，退出码非 0 就会在
    管理台造成一条永不消失的「异常」——健康度必须只看常驻服务。
    """
    monkeypatch.setenv("KUSTOS_COMPOSE_PROJECT", "kustos")

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/json":
            return httpx.Response(200, json=[
                _container("appid", "kustos-app-1", "app", "running", "Up 1 hour"),
                _container("pytestid", "kustos-test-run-x8f2", "app", "exited", "Exited (137) 3 weeks ago", oneoff="True"),
            ])
        if path == "/containers/appid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "running", "StartedAt": None, "ExitCode": 0},
            })
        if path == "/containers/pytestid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "exited", "ExitCode": 137},
            })
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert [c["service"] for c in result["components"]] == ["app"]
    assert result["summary"]["stopped"] == 0


@pytest.mark.asyncio
async def test_task_services_survive_oneoff_filter(monkeypatch):
    """init 本身经 `compose run` 执行，带 oneoff 标签，但它是有效组件。

    它的退出码有语义（0 = 迁移与管理员引导成功），面板还有专门的提示文案，
    所以不能按 oneoff 一刀切排除。
    """
    monkeypatch.setenv("KUSTOS_COMPOSE_PROJECT", "kustos")

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/json":
            return httpx.Response(200, json=[
                _container("initid", "kustos-init-run-a1b2", "init", "exited", "Exited (0) 2 min ago", oneoff="True"),
            ])
        if path == "/containers/initid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "exited", "ExitCode": 0},
            })
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert [c["service"] for c in result["components"]] == ["init"]
    assert result["components"][0]["exit_code"] == 0


@pytest.mark.asyncio
async def test_test_service_containers_are_not_components(monkeypatch):
    """测试服务容器同属一次性作业，不计入组件健康度。

    compose 的 test 服务只有显式 `run --rm test` 才启动；被中断的运行会把
    容器留在 exited(137)，而 `up` 重建栈时不会回收它，所以按服务名排除，
    不依赖调用方记得清理。
    """
    monkeypatch.setenv("KUSTOS_COMPOSE_PROJECT", "kustos")

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/containers/json":
            return httpx.Response(200, json=[
                _container("appid", "kustos-app-1", "app", "running", "Up 1 hour"),
                _container("testid", "kustos-test-1", "test", "exited", "Exited (137) 3 weeks ago"),
            ])
        if path == "/containers/appid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "running", "StartedAt": None, "ExitCode": 0},
            })
        if path == "/containers/testid/json":
            return httpx.Response(200, json={
                "RestartCount": 0,
                "State": {"Status": "exited", "ExitCode": 137},
            })
        return httpx.Response(404)

    async with _client(handler) as client:
        result = await orch.get_orchestration_service().get_components(client=client)

    assert [c["service"] for c in result["components"]] == ["app"]
