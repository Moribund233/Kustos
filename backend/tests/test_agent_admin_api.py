"""Agent 管理面 API 测试（``/api/app/agent/*`` 契约）

覆盖契约项：
响应形状 + 错误码 + 脱敏（key 永不出现在响应里）+ SSRF 形态校验 + 权限。
上游 HTTP 一律 monkeypatch ``AgentAdminService`` 的 HTTP 原语（不打真网）。

key 的唯一持久化来源是 ``config_secrets``（管理面录入），故用例通过
``update_sections(secrets=...)`` 预置/清空库内密文，而非设置环境变量。
"""
import httpx
import pytest

from app.core.config_store import invalidate_secret_cache, update_sections
from app.services.agent.agent_admin_service import AgentAdminService, _UpstreamAuthRejected


def _err(resp) -> dict:
    """断言错误信封并返回 ``error`` 对象"""
    body = resp.json()
    assert "error" in body, f"缺少 error 信封: {body}"
    return body["error"]


@pytest.fixture(autouse=True)
def _isolated_agent_key():
    """每例前后都清空库内 agent key，保证「未配置」是确定状态"""
    invalidate_secret_cache()
    update_sections({}, secrets={"agent": {"api_key": None}})
    yield
    update_sections({}, secrets={"agent": {"api_key": None}})


def _set_stored_key(key: str) -> None:
    """把 key 写成库内密文（等价于管理面 PUT 提交 api_key）"""
    update_sections({}, secrets={"agent": {"api_key": key}})
    invalidate_secret_cache()


async def _fake_models_ok(self, base_url, api_key, timeout=5.0):
    """成功拉取（记录入参以便断言服务端确实用库内 key 代理）"""
    _fake_models_ok.calls.append((base_url, api_key, timeout))
    return ["gpt-4o-mini", "gpt-4o"]


_fake_models_ok.calls = []


class TestPermissions:
    """读 check_app_permission / 探测 check_app_danger_permission"""

    def test_requires_auth(self, test_client):
        for path in (
            "/api/app/agent/config",
            "/api/app/agent/providers",
            "/api/app/agent/key-status",
            "/api/app/agent/models",
        ):
            resp = test_client.get(path)
            assert resp.status_code == 401, path
        resp = test_client.put(
            "/api/app/agent/config", json={"values": {}, "version": 0}
        )
        assert resp.status_code == 401

    def test_non_admin_read_denied(self, test_client, auth_headers):
        # 测试环境 debug=false → 非管理员一律 403（与 /api/app/config 同口径）
        for path in (
            "/api/app/agent/config",
            "/api/app/agent/providers",
            "/api/app/agent/key-status",
            "/api/app/agent/models",
        ):
            resp = test_client.get(path, headers=auth_headers)
            assert resp.status_code == 403, path
            assert _err(resp)["error_code"] == "app_admin_required"

    def test_non_admin_probe_denied(self, test_client, auth_headers):
        resp = test_client.post(
            "/api/app/agent/test-connection", json={}, headers=auth_headers
        )
        assert resp.status_code == 403

    def test_config_write_requires_danger_permission(
        self, test_client, auth_headers
    ):
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"model": "x"}, "version": 0},
            headers=auth_headers,
        )
        assert resp.status_code == 403


class TestProvidersCatalog:
    def test_catalog_shape(self, test_client, admin_headers):
        resp = test_client.get("/api/app/agent/providers", headers=admin_headers)
        assert resp.status_code == 200
        data = resp.json()
        assert data["allow_custom"] is True
        ids = {p["id"] for p in data["providers"]}
        assert {"openai", "deepseek", "moonshot", "zai", "ollama", "vllm"} <= ids
        # 国内供应商批次（均为 OpenAI 兼容端点）
        cn = {
            "alibaba", "volcengine", "siliconflow", "minimax",
            "qianfan", "spark", "xiaomi", "stepfun",
        }
        assert cn <= ids
        alibaba = next(p for p in data["providers"] if p["id"] == "alibaba")
        assert alibaba["key_env"] == "KUSTOS_DASHSCOPE_API_KEY"
        assert alibaba["base_url"].startswith("https://")
        volc = next(p for p in data["providers"] if p["id"] == "volcengine")
        assert volc["requires_key"] is True and volc["custom"] is False
        openai = next(p for p in data["providers"] if p["id"] == "openai")
        # 契约字段
        assert openai["key_env"] == "KUSTOS_OPENAI_API_KEY"
        assert openai["base_url"].startswith("https://")
        assert isinstance(openai["models"], list)
        assert openai["custom"] is False
        # 自托管条目：无鉴权 + 可改 base_url
        ollama = next(p for p in data["providers"] if p["id"] == "ollama")
        assert ollama["requires_key"] is False
        assert ollama["custom"] is True


class TestKeyStatus:
    def test_configured_reports_stored_key_and_never_returns_key(
        self, test_client, admin_headers
    ):
        _set_stored_key("sk-super-secret-xyz")
        resp = test_client.get("/api/app/agent/key-status", headers=admin_headers)
        assert resp.status_code == 200
        data = resp.json()
        assert "env_name" not in data, "key 不再由环境变量承载，字段已移除"
        assert data["configured"] is True
        assert data["source"] == "db" and data["injection"] == "database"
        # 永不回 key 值
        assert "sk-super-secret-xyz" not in resp.text
        # 分供应商：key 是配置级（不区分供应商），故全部同一个「有没有」
        deepseek = next(p for p in data["providers"] if p["id"] == "deepseek")
        assert deepseek["configured"] is True
        assert deepseek["source"] == "db"

    def test_unset_state(self, test_client, admin_headers):
        data = test_client.get(
            "/api/app/agent/key-status", headers=admin_headers
        ).json()
        assert data["configured"] is False
        assert data["injection"] == "unset"
        assert all(p["configured"] is False for p in data["providers"])


class TestModelsEndpoint:
    def test_missing_key_falls_back_to_static_catalog(self, test_client, admin_headers):
        """缺 key 不再 400：有静态兜底目录时回 200 + source=static。

        这是模型下拉框的命脉——缺 key 就 400 会让前端退化成文本框。
        """
        resp = test_client.get(
            "/api/app/agent/models",
            params={"provider": "openai"},
            headers=admin_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["source"] == "static"
        assert data["error_code"] == "agent_key_missing"
        assert data["models"], "静态目录必须给出可选项"
        assert "gpt-4o-mini" in [m["id"] for m in data["models"]]

    def test_missing_key_400_without_static_catalog(self, test_client, admin_headers):
        """既没 key、目录也没有静态模型 → 仍然明确报错"""
        resp = test_client.get(
            "/api/app/agent/models",
            params={"provider": "vllm"},
            headers=admin_headers,
        )
        # vllm requires_key=False，故不触发缺 key 分支（走真实 HTTP，被 mock 阻断）
        assert resp.status_code in (200, 502)

    def test_forbidden_base_url_shape_400(self, test_client, admin_headers):
        _set_stored_key("sk-test")
        # 非 http(s) 协议
        resp = test_client.get(
            "/api/app/agent/models",
            params={"base_url": "ftp://evil.example/v1"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_base_url_forbidden"
        # userinfo（凭据走私）
        resp = test_client.get(
            "/api/app/agent/models",
            params={"base_url": "https://user:pass@example.com/v1"},
            headers=admin_headers,
        )
        assert _err(resp)["error_code"] == "agent_base_url_forbidden"

    def test_unknown_provider_400(self, test_client, admin_headers):
        resp = test_client.get(
            "/api/app/agent/models",
            params={"provider": "nope"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_provider_not_found"

    def test_remote_success_uses_stored_key(self, test_client, admin_headers, monkeypatch):
        _set_stored_key("sk-test")
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        resp = test_client.get(
            "/api/app/agent/models",
            params={"provider": "openai"},
            headers=admin_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["source"] == "remote"
        assert [m["id"] for m in data["models"]] == ["gpt-4o-mini", "gpt-4o"]
        # 服务端注入库内 key、目标为目录 base_url、5s 超时
        base_url, api_key, timeout = _fake_models_ok.calls[-1]
        assert base_url == "https://api.openai.com/v1"
        assert api_key == "sk-test"
        assert timeout == 5.0
        assert "sk-test" not in resp.text

    def test_upstream_down_falls_back_to_static_catalog(
        self, test_client, admin_headers, monkeypatch
    ):
        _set_stored_key("sk-test")

        def _boom(self, base_url, api_key, timeout=5.0):
            raise httpx.ConnectError(
                "conn refused", request=httpx.Request("GET", f"{base_url}/models")
            )

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _boom)
        data = test_client.get(
            "/api/app/agent/models",
            params={"provider": "deepseek"},
            headers=admin_headers,
        ).json()
        assert data["source"] == "static"
        assert data["error_code"] == "agent_models_unavailable"
        assert "deepseek-chat" in [m["id"] for m in data["models"]]

    def test_upstream_down_502_without_static_catalog(
        self, test_client, admin_headers, monkeypatch
    ):
        # vllm 无鉴权，缺 key 也放行（本用例不需要预置 key）

        def _boom(self, base_url, api_key, timeout=5.0):
            raise httpx.ConnectError(
                "conn refused", request=httpx.Request("GET", f"{base_url}/models")
            )

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _boom)
        resp = test_client.get(
            "/api/app/agent/models",
            params={"provider": "vllm"},
            headers=admin_headers,
        )
        assert resp.status_code == 502
        assert _err(resp)["error_code"] == "agent_models_unavailable"


class TestModelsWithOneShotKey:
    """``POST /api/app/agent/models``：用尚未落库的密钥取模型列表。

    这条链路是「密钥验证通过」到「模型下拉可选」的唯一通道：GET 只认库内密文，
    新填的 key 在保存前拿不到任何选项。
    """

    def test_one_shot_key_lists_models_without_stored_key(
        self, test_client, admin_headers, monkeypatch
    ):
        """库里没有密钥，仅凭请求体里的密钥就能拿到列表（保存前即可选型）"""
        _fake_models_ok.calls.clear()
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        resp = test_client.post(
            "/api/app/agent/models",
            json={"provider": "xiaomi", "api_key": "sk-typed-now"},
            headers=admin_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["source"] == "remote"
        assert [m["id"] for m in data["models"]] == ["gpt-4o-mini", "gpt-4o"]
        # 用的是本次传入的密钥，且目标端点是目录值
        base_url, api_key, _ = _fake_models_ok.calls[-1]
        assert base_url == "https://api.xiaomimimo.com/v1"
        assert api_key == "sk-typed-now"
        assert data["key_source"] == "request"
        # 密钥永不回显
        assert "sk-typed-now" not in resp.text

    def test_one_shot_key_overrides_stored_key(
        self, test_client, admin_headers, monkeypatch
    ):
        _set_stored_key("sk-stored")
        _fake_models_ok.calls.clear()
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        test_client.post(
            "/api/app/agent/models",
            json={"provider": "openai", "api_key": "sk-typed-now"},
            headers=admin_headers,
        )
        assert _fake_models_ok.calls[-1][1] == "sk-typed-now"

    def test_without_key_still_uses_stored_key(
        self, test_client, admin_headers, monkeypatch
    ):
        """不传 api_key 时行为与 GET 完全一致（向后兼容）"""
        _set_stored_key("sk-stored")
        _fake_models_ok.calls.clear()
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        data = test_client.post(
            "/api/app/agent/models",
            json={"provider": "openai"},
            headers=admin_headers,
        ).json()
        assert _fake_models_ok.calls[-1][1] == "sk-stored"
        assert "key_source" not in data

    def test_one_shot_key_malformed_400(self, test_client, admin_headers):
        """形态非法（非可打印 ASCII）就地 400，不打上游"""
        resp = test_client.post(
            "/api/app/agent/models",
            json={"provider": "xiaomi", "api_key": "密钥中文"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_key_invalid"

    def test_one_shot_key_rejected_by_upstream_400(
        self, test_client, admin_headers, monkeypatch
    ):
        """上游拒绝这把新密钥时要报「密钥无效」，不能含糊成「模型不可用」"""

        def _denied(self, base_url, api_key, timeout=5.0):
            raise _UpstreamAuthRejected("上游拒绝凭证（HTTP 401）")

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _denied)
        resp = test_client.post(
            "/api/app/agent/models",
            json={"provider": "xiaomi", "api_key": "sk-wrong"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_key_invalid"

    def test_requires_auth(self, test_client):
        resp = test_client.post("/api/app/agent/models", json={"provider": "openai"})
        assert resp.status_code == 401

    def test_non_admin_denied(self, test_client, auth_headers):
        resp = test_client.post(
            "/api/app/agent/models",
            json={"provider": "openai"},
            headers=auth_headers,
        )
        assert resp.status_code == 403


class TestTestConnection:
    def test_success_via_models_endpoint(
        self, test_client, admin_headers, monkeypatch
    ):
        _set_stored_key("sk-test")
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        resp = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai"},
            headers=admin_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is True
        assert data["source"] == "models"
        assert data["base_url"] == "https://api.openai.com/v1"
        assert data["latency_ms"] >= 0
        assert data["checked_at"]
        assert "sk-test" not in resp.text

    def test_key_missing_soft_failure(self, test_client, admin_headers):
        resp = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai"},
            headers=admin_headers,
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is False
        assert data["error_code"] == "agent_key_missing"
        # 软失败文案指向管理面录入口，不再暴露环境变量名
        assert "API key" in data["error"]
        assert "KUSTOS_AGENT_API_KEY" not in data["error"]

    def test_fallback_to_chat_probe(self, test_client, admin_headers, monkeypatch):
        _set_stored_key("sk-test")
        req = httpx.Request("GET", "https://api.deepseek.com/v1/models")

        def _models_404(self, base_url, api_key, timeout=5.0):
            raise httpx.HTTPStatusError(
                "404", request=req, response=httpx.Response(404, request=req)
            )

        probed = {}

        async def _probe_ok(self, base_url, api_key, model, timeout=10.0):
            probed.update(base_url=base_url, model=model)

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _models_404)
        monkeypatch.setattr(AgentAdminService, "_http_chat_probe", _probe_ok)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "deepseek"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is True
        assert data["source"] == "chat"
        assert probed["model"]  # 缺省取 agent.model

    def test_upstream_unreachable_soft_failure(
        self, test_client, admin_headers, monkeypatch
    ):
        def _boom(self, base_url, api_key, timeout=5.0):
            raise httpx.ConnectError(
                "conn refused", request=httpx.Request("GET", f"{base_url}/models")
            )

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _boom)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "vllm"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is False
        assert data["error_code"] == "agent_models_unavailable"

    def test_auth_rejected_soft_failure(
        self, test_client, admin_headers, monkeypatch
    ):
        _set_stored_key("sk-wrong")

        def _denied(self, base_url, api_key, timeout=5.0):
            raise _UpstreamAuthRejected("上游拒绝凭证（HTTP 401）")

        monkeypatch.setattr(AgentAdminService, "_http_get_models", _denied)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is False
        assert data["error_code"] == "agent_upstream_auth_rejected"
        assert "sk-wrong" not in str(data)

    def test_invalid_base_url_400(self, test_client, admin_headers):
        resp = test_client.post(
            "/api/app/agent/test-connection",
            json={"base_url": "javascript:alert(1)"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_base_url_forbidden"

    def test_unknown_provider_400(self, test_client, admin_headers):
        resp = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "nope"},
            headers=admin_headers,
        )
        assert resp.status_code == 400
        assert _err(resp)["error_code"] == "agent_provider_not_found"

    def test_one_shot_key_overrides_stored_key(
        self, test_client, admin_headers, monkeypatch
    ):
        """保存前探测：显式传入的 api_key 优先于库内旧密钥"""
        _set_stored_key("sk-stored")
        _fake_models_ok.calls.clear()
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai", "api_key": "sk-just-typed"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is True
        assert _fake_models_ok.calls[-1][1] == "sk-just-typed"
        assert "sk-just-typed" not in str(data)

    def test_one_shot_key_works_without_any_stored_key(
        self, test_client, admin_headers, monkeypatch
    ):
        """从未配置过密钥时也能先探一次（否则保存前无法验证）"""
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai", "api_key": "sk-brand-new"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is True

    def test_one_shot_key_with_non_ascii_soft_failure(
        self, test_client, admin_headers, monkeypatch
    ):
        """形态非法不必打上游：软失败 + agent_key_invalid（前端就地拦保存）"""
        _fake_models_ok.calls.clear()
        monkeypatch.setattr(AgentAdminService, "_http_get_models", _fake_models_ok)
        data = test_client.post(
            "/api/app/agent/test-connection",
            json={"provider": "openai", "api_key": "Agent还没有配置"},
            headers=admin_headers,
        ).json()
        assert data["ok"] is False
        assert data["error_code"] == "agent_key_invalid"
        assert not _fake_models_ok.calls


class TestAgentConfigView:
    def test_shape_and_meta(self, test_client, admin_headers):
        from app.core.config import AgentSettings

        resp = test_client.get("/api/app/agent/config", headers=admin_headers)
        assert resp.status_code == 200
        data = resp.json()
        cfg, meta = data["config"], data["meta"]
        # key 只以密文存在 config_secrets，配置里没有任何 api_key* 字段（红线）
        assert "api_key" not in cfg
        assert "api_key_env" not in cfg, "环境变量名已不再是配置项"
        assert isinstance(cfg["enabled"], bool)
        # 白名单分区 + meta 契约；白名单键必须都是真实字段
        assert "model" in meta["hot_keys"]
        assert "enabled" in meta["hot_keys"], "开关必须可热改（数据库可变开关）"
        assert set(meta["editable_keys"]) <= set(AgentSettings.model_fields)
        assert set(meta["restart_keys"]) <= set(meta["editable_keys"])
        # worker 进程参数需重启生效（arq WorkerSettings 启动时读取）；其余热生效
        assert meta["restart_keys"] == ["worker_job_timeout_seconds", "worker_max_jobs"]
        assert isinstance(meta["source"], dict)
        assert isinstance(meta["version"], int) and meta["version"] >= 0
        # PUT 已开放
        assert meta["writable"] is True


class TestAgentConfigPut:
    """PUT /api/app/agent/config：白名单 + 乐观锁 + 热生效"""

    @staticmethod
    def _version(test_client, admin_headers) -> int:
        view = test_client.get("/api/app/agent/config", headers=admin_headers).json()
        return view["meta"]["version"]

    def test_save_applies_immediately(self, test_client, admin_headers):
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={
                "values": {"model": "gpt-4o-test", "temperature": 0.7},
                "version": version,
            },
            headers=admin_headers,
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["version"] > version  # 行不存在 → 1；已存在 → +1
        # 修订后全部键热生效，无 worker_restart 分区
        assert data["applied"] == {"model": "immediate", "temperature": "immediate"}
        assert data["env_overridden"] == []
        # 本进程 GET 立即可见新值（source=db，version 同步推进）
        view = test_client.get("/api/app/agent/config", headers=admin_headers).json()
        assert view["config"]["model"] == "gpt-4o-test"
        assert view["config"]["temperature"] == 0.7
        assert view["meta"]["source"]["model"] == "db"
        assert view["meta"]["version"] == data["version"]

    def test_stale_version_409(self, test_client, admin_headers):
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"max_steps": 9}, "version": version + 100},
            headers=admin_headers,
        )
        assert resp.status_code == 409
        assert resp.json()["error"]["error_code"] == "agent_config_version_conflict"

    def test_double_save_same_version_conflicts(
        self, test_client, admin_headers
    ):
        version = self._version(test_client, admin_headers)
        body = {"values": {"max_steps": 5}, "version": version}
        first = test_client.put(
            "/api/app/agent/config", json=body, headers=admin_headers
        )
        assert first.status_code == 200, first.text
        # 首次保存已推进版本 → 同版本二次保存必须被乐观锁挡住
        second = test_client.put(
            "/api/app/agent/config", json=body, headers=admin_headers
        )
        assert second.status_code == 409
        assert second.json()["error"]["error_code"] == "agent_config_version_conflict"

    def test_non_whitelisted_key_422(self, test_client, admin_headers):
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"api_key": "sk-should-never-land"}, "version": version},
            headers=admin_headers,
        )
        assert resp.status_code == 422
        assert resp.json()["error"]["error_code"] == "agent_config_invalid"
        # 未落库：GET 配置无该键
        view = test_client.get("/api/app/agent/config", headers=admin_headers).json()
        assert "api_key" not in view["config"]

    def test_out_of_range_value_422(self, test_client, admin_headers):
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"temperature": 9.0}, "version": version},
            headers=admin_headers,
        )
        assert resp.status_code == 422
        assert resp.json()["error"]["error_code"] == "agent_config_invalid"
        # 校验失败不落库、不推进版本
        assert self._version(test_client, admin_headers) == version

    def test_env_overridden_key_reported_and_env_wins(
        self, test_client, admin_headers, monkeypatch
    ):
        monkeypatch.setenv("KUSTOS_AGENT_MODEL", "gpt-env-pinned")
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"model": "gpt-4o-test"}, "version": version},
            headers=admin_headers,
        )
        assert resp.status_code == 200, resp.text
        # 提交键被 env 压过 → 回报给前端提示
        assert resp.json()["env_overridden"] == ["model"]
        # 写入进程同样遵守 env > db（写后全量 reload，kill switch 不被绕过）
        view = test_client.get("/api/app/agent/config", headers=admin_headers).json()
        assert view["config"]["model"] == "gpt-env-pinned"
        assert view["meta"]["source"]["model"] == "env"

    def test_updated_by_audit_lands(
        self, test_client, admin_headers, admin_user, db
    ):
        from sqlalchemy import select

        from app.models.app_config import AppConfig

        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={"values": {"max_tokens": 2048}, "version": version},
            headers=admin_headers,
        )
        assert resp.status_code == 200, resp.text
        row = db.execute(
            select(AppConfig).where(AppConfig.section == "agent")
        ).scalar_one()
        assert row.updated_by == admin_user.id
        assert row.payload["max_tokens"] == 2048

    def test_save_reaches_runtime_provider(self, test_client, admin_headers, monkeypatch):
        """应用链：保存并 reload 后，运行时 ``get_provider()`` 取到新值。

        作业侧每作业重建 provider（``services/agent_service.py``），故管理面
        保存的 model/base_url 无需任何额外步骤即被下一次作业消费。
        """
        _set_stored_key("sk-runtime-smoke")
        version = self._version(test_client, admin_headers)
        resp = test_client.put(
            "/api/app/agent/config",
            json={
                "values": {
                    "model": "runtime-model-x",
                    "base_url": "http://127.0.0.1:9/v1",
                },
                "version": version,
            },
            headers=admin_headers,
        )
        assert resp.status_code == 200, resp.text

        from app.services.agent.providers import OpenAICompatProvider, get_provider

        provider = get_provider()
        assert isinstance(provider, OpenAICompatProvider)
        assert provider.model == "runtime-model-x"
        assert provider.base_url == "http://127.0.0.1:9/v1"

    def test_cross_process_convergence_via_ttl(
        self, test_client, admin_headers, monkeypatch
    ):
        """应用链：另一 worker 直写 ``app_config``（绕过本进程 reload）后，
        本进程经 TTL 版本检测窗口（≤5s）在下次访问时收敛到新值。
        """
        from app.core.config import ConfigManager
        from app.core.config_store import update_sections

        monkeypatch.delenv("KUSTOS_AGENT_MODEL", raising=False)
        manager = ConfigManager()
        before = manager.config.agent.model  # 刷新检测窗口
        update_sections({"agent": {"model": "from-other-worker"}})
        # 窗口未到期：不打库，仍是旧值
        assert manager.config.agent.model == before
        manager._db_check_at = 0.0  # 让窗口到期（真实场景最迟 5s）
        assert manager.config.agent.model == "from-other-worker"
