"""
消息删除的实时广播 — API 集成测试

DELETE /rooms/{room_id}/messages/{msg_id} 落库后须向房间广播
`chat_message_deleted`，让在线成员就地移除/替换该消息，不必等下次拉取历史。
广播失败不得影响删除结果。
"""
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, patch

import pytest


def _create_room(test_client, auth_headers, name: str) -> str:
    resp = test_client.post(
        "/api/v1/repositories",
        json={"name": name, "description": "test", "is_public": True},
        headers=auth_headers,
    )
    repo_id = resp.json()["id"]
    room = test_client.get(f"/api/v1/repositories/{repo_id}/room", headers=auth_headers)
    return room.json()["id"]


def _seed_message(db, room_id: str, sender_id, content: str = "待删除") -> str:
    from app.models.chat_message import ChatMessage

    message = ChatMessage(
        room_id=uuid.UUID(room_id),
        sender_id=sender_id,
        content=content,
        message_type="text",
        created_at=datetime.now(timezone.utc),
    )
    db.add(message)
    db.commit()
    db.refresh(message)
    return str(message.id)


def test_delete_broadcasts_to_room(test_client, auth_headers, test_user, db):
    room_id = _create_room(test_client, auth_headers, "msg-del-broadcast-repo")
    message_id = _seed_message(db, room_id, test_user.id)

    manager = AsyncMock()
    manager.send_to_room = AsyncMock(return_value=1)
    with patch("app.utils.ws_manager.ConnectionManager", return_value=manager):
        response = test_client.delete(
            f"/api/v1/rooms/{room_id}/messages/{message_id}",
            headers=auth_headers,
        )

    assert response.status_code == 200
    assert response.json() == {"success": True}
    manager.send_to_room.assert_called_once()
    args = manager.send_to_room.call_args
    assert str(args[0][0]) == room_id
    payload = args[0][1]
    assert payload["type"] == "chat_message_deleted"
    assert str(payload["room_id"]) == room_id
    assert str(payload["message_id"]) == message_id
    assert payload["revoke"] is False
    assert payload["actor_username"] == test_user.username


def test_delete_succeeds_even_if_broadcast_fails(test_client, auth_headers, test_user, db):
    room_id = _create_room(test_client, auth_headers, "msg-del-broadcast-fail-repo")
    message_id = _seed_message(db, room_id, test_user.id)

    manager = AsyncMock()
    manager.send_to_room = AsyncMock(side_effect=RuntimeError("ws down"))
    with patch("app.utils.ws_manager.ConnectionManager", return_value=manager):
        response = test_client.delete(
            f"/api/v1/rooms/{room_id}/messages/{message_id}",
            headers=auth_headers,
        )

    assert response.status_code == 200
    assert response.json() == {"success": True}


def test_revoke_broadcast_carries_flag(test_client, auth_headers, test_user, db):
    room_id = _create_room(test_client, auth_headers, "msg-revoke-broadcast-repo")
    message_id = _seed_message(db, room_id, test_user.id)

    manager = AsyncMock()
    manager.send_to_room = AsyncMock(return_value=1)
    with patch("app.utils.ws_manager.ConnectionManager", return_value=manager):
        response = test_client.delete(
            f"/api/v1/rooms/{room_id}/messages/{message_id}?revoke=true",
            headers=auth_headers,
        )

    assert response.status_code == 200
    payload = manager.send_to_room.call_args[0][1]
    assert payload["revoke"] is True
    # 撤回标记须落库：重载后仍能看到「XX 撤回了一条消息」
    from app.models.chat_message import ChatMessage
    msg = db.query(ChatMessage).filter(ChatMessage.id == uuid.UUID(message_id)).one()
    assert msg.metadata_["deletion"]["kind"] == "revoked"
    assert msg.metadata_["deletion"]["actor_id"] == str(test_user.id)
