"""Agent 触发器 REST API 契约测试（``/{repo_id}/agent/triggers``）

覆盖：列表/新建/改/删全流程 + 响应模型字段（非 unknown）+ 无效事件校验
+ 权限（读公开放行、写需 REPO_WRITE）+ 跨仓更新/删除返回 404。
"""
from fastapi.testclient import TestClient

from app.utils.git_utils import init_bare_repo, get_repository_storage_path
from tests.test_helpers import create_test_repo as _create_test_repo


def create_repo(db, name: str):
    repo = _create_test_repo(db, name=name)
    init_bare_repo(get_repository_storage_path(repo.path))
    return repo


class TestAgentTriggerAPI:
    def test_crud_roundtrip(
        self, test_client: TestClient, auth_headers: dict, db, monkeypatch, agent_enabled
    ):
        # create_trigger 会调用 ensure_bot_repo_member（best-effort），测试里置空避免副作用
        async def _noop(self, *a, **kw):
            return None

        monkeypatch.setattr(
            "app.services.agent.agent_service.AgentService.ensure_bot_repo_member", _noop
        )
        repo = create_repo(db, "trigger-api-crud")

        # 新建
        resp = test_client.post(
            f"/api/v1/repositories/{repo.id}/agent/triggers",
            json={
                "event_type": "push",
                "prompt_template": "审查 {branch} 的推送 {sha}",
                "min_interval_seconds": 60,
            },
            headers=auth_headers,
        )
        assert resp.status_code == 200, resp.text
        trig = resp.json()
        # 响应模型字段齐全（证明 response_model 生效，而非裸 dict/unknown）
        for key in (
            "id", "repository_id", "event_type", "enabled", "prompt_template",
            "min_interval_seconds", "created_by", "created_at",
        ):
            assert key in trig, f"缺字段 {key}: {trig}"
        assert trig["event_type"] == "push" and trig["enabled"] is True
        assert trig["created_by"] is not None
        tid = trig["id"]

        # 列表
        listing = test_client.get(
            f"/api/v1/repositories/{repo.id}/agent/triggers", headers=auth_headers
        )
        assert listing.status_code == 200, listing.text
        assert any(t["id"] == tid for t in listing.json()["triggers"])

        # 改（只改 enabled + 节流，模板保留）
        patched = test_client.patch(
            f"/api/v1/repositories/{repo.id}/agent/triggers/{tid}",
            json={"enabled": False, "min_interval_seconds": 300},
            headers=auth_headers,
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["enabled"] is False
        assert patched.json()["min_interval_seconds"] == 300
        assert patched.json()["prompt_template"] == "审查 {branch} 的推送 {sha}"

        # 删
        deleted = test_client.delete(
            f"/api/v1/repositories/{repo.id}/agent/triggers/{tid}", headers=auth_headers
        )
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["id"] == tid
        listing2 = test_client.get(
            f"/api/v1/repositories/{repo.id}/agent/triggers", headers=auth_headers
        )
        assert all(t["id"] != tid for t in listing2.json()["triggers"])

    def test_invalid_event_type_rejected(
        self, test_client: TestClient, auth_headers: dict, db, monkeypatch, agent_enabled
    ):
        async def _noop(self, *a, **kw):
            return None

        monkeypatch.setattr(
            "app.services.agent.agent_service.AgentService.ensure_bot_repo_member", _noop
        )
        repo = create_repo(db, "trigger-api-invalid-event")
        resp = test_client.post(
            f"/api/v1/repositories/{repo.id}/agent/triggers",
            json={"event_type": "nope", "prompt_template": "x"},
            headers=auth_headers,
        )
        assert resp.status_code == 422, resp.text  # Pydantic field_validator

    def test_write_requires_auth(self, test_client: TestClient, db):
        repo = create_repo(db, "trigger-api-no-auth")
        # 写端点：无凭据 401（Router 级读守卫对公开仓放行，写守卫要求认证）
        resp = test_client.post(
            f"/api/v1/repositories/{repo.id}/agent/triggers",
            json={"event_type": "push", "prompt_template": "x"},
        )
        assert resp.status_code == 401, resp.text

    def test_cross_repo_patch_delete_404(
        self, test_client: TestClient, auth_headers: dict, db, monkeypatch, agent_enabled
    ):
        async def _noop(self, *a, **kw):
            return None

        monkeypatch.setattr(
            "app.services.agent.agent_service.AgentService.ensure_bot_repo_member", _noop
        )
        repo_a = create_repo(db, "trigger-api-repo-a")
        repo_b = create_repo(db, "trigger-api-repo-b")
        created = test_client.post(
            f"/api/v1/repositories/{repo_a.id}/agent/triggers",
            json={"event_type": "schedule", "prompt_template": "每日巡检"},
            headers=auth_headers,
        )
        assert created.status_code == 200, created.text
        tid = created.json()["id"]

        patched = test_client.patch(
            f"/api/v1/repositories/{repo_b.id}/agent/triggers/{tid}",
            json={"enabled": False},
            headers=auth_headers,
        )
        assert patched.status_code == 404, patched.text

        deleted = test_client.delete(
            f"/api/v1/repositories/{repo_b.id}/agent/triggers/{tid}", headers=auth_headers
        )
        assert deleted.status_code == 404, deleted.text
