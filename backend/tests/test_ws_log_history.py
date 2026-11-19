"""WebSocket 日志订阅的历史帧口径。

回归目标：``log_history`` 必须与实时 ``log`` 帧用**同一套过滤器**。
曾出现过：订阅 ``levels=["ERROR"]`` 后实时帧被正确过滤，但首屏历史仍把
缓冲区里的 INFO 全量回放，看起来像过滤器没生效。
"""
import pytest

import app.api.ws.handlers.log_handler as log_handler
from app.utils.ws_log_handler import LogBuffer, LogEntry


class _FakeConnection:
    """只记录 send 的负载，不碰真实 WS。"""

    def __init__(self):
        self.sent = []

    async def send(self, payload):
        self.sent.append(payload)


class _FakeHandler:
    """把真实的 LogBuffer 喂给处理器，其余字段留空。"""

    def __init__(self, entries):
        self.buffer = LogBuffer(max_size=100)
        for entry in entries:
            self.buffer._buffer.append(entry)
        self.subscription_manager = _FakeSubscriptions()


class _FakeSubscriptions:
    def __init__(self):
        self.calls = []

    async def subscribe(self, connection, levels=None, loggers=None, keywords=None):
        self.calls.append({"levels": levels, "loggers": loggers, "keywords": keywords})


def _entry(level: str, message: str) -> LogEntry:
    return LogEntry(
        timestamp="2026-11-19 13:00:00",
        level=level,
        logger="app",
        message=message,
    )


def _history(conn):
    return [frame for frame in conn.sent if frame.get("type") == "log_history"]


@pytest.fixture
def mixed_handler(monkeypatch):
    entries = [
        _entry("INFO", "info-1"),
        _entry("ERROR", "error-1"),
        _entry("INFO", "info-2"),
        _entry("WARNING", "warn-1"),
    ]
    handler = _FakeHandler(entries)
    monkeypatch.setattr(log_handler, "get_websocket_log_handler", lambda: handler)
    return handler


class TestLogHistoryFiltering:
    async def test_single_level_only_returns_that_level(
        self, mixed_handler, monkeypatch
    ):
        monkeypatch.setattr(
            log_handler, "get_websocket_log_handler", lambda: mixed_handler
        )
        conn = _FakeConnection()
        conn.metadata = {"is_admin": True}

        await log_handler.handle_subscribe_logs(
            conn, {"filters": {"levels": ["ERROR"]}, "history_count": 50}
        )

        frames = _history(conn)
        assert len(frames) == 1
        assert [log["message"] for log in frames[0]["logs"]] == ["error-1"]
        assert frames[0]["total"] == 1

    async def test_multi_level_keeps_all_listed_levels(
        self, mixed_handler, monkeypatch
    ):
        monkeypatch.setattr(
            log_handler, "get_websocket_log_handler", lambda: mixed_handler
        )
        conn = _FakeConnection()
        conn.metadata = {"is_admin": True}

        await log_handler.handle_subscribe_logs(
            conn, {"filters": {"levels": ["ERROR", "WARNING"]}, "history_count": 50}
        )

        frames = _history(conn)
        assert [log["message"] for log in frames[0]["logs"]] == ["error-1", "warn-1"]

    async def test_non_admin_gets_error_frame_not_history(self, mixed_handler):
        conn = _FakeConnection()
        conn.metadata = {"is_admin": False}

        await log_handler.handle_subscribe_logs(
            conn, {"filters": {"levels": ["INFO"]}, "history_count": 50}
        )

        assert _history(conn) == []
        assert any(frame.get("type") == "error" for frame in conn.sent)

    async def test_omitted_levels_means_no_filter(self, mixed_handler, monkeypatch):
        """「全部级别」= 不传 levels，此时不得默认砍掉 DEBUG 等其它级别"""
        monkeypatch.setattr(
            log_handler, "get_websocket_log_handler", lambda: mixed_handler
        )
        conn = _FakeConnection()
        conn.metadata = {"is_admin": True}

        await log_handler.handle_subscribe_logs(
            conn, {"filters": {}, "history_count": 50}
        )

        frames = _history(conn)
        messages = [log["message"] for log in frames[0]["logs"]]
        # 四条全在，含 WARNING 与 INFO——没有被默认级别集合截断
        assert messages == ["info-1", "error-1", "info-2", "warn-1"]
        # 订阅确认里 levels 应为 None（前端据此显示「全部」）
        subscribed = [f for f in conn.sent if f.get("type") == "logs_subscribed"]
        assert subscribed[0]["filters"]["levels"] is None
