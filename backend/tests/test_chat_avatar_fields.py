"""
团队聊天头像字段 — 成员与消息 DTO 需携带头像元数据。

前端用 avatar_url 展示真实头像、用 full_name 展示昵称；
若接口不下发这两个字段，聊天区只能回落到用户名首字母块，
表现为「昵称对但头像没同步」。
"""
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.repository import Repository
from app.models.user import User
from app.services.realtime.room_service import RoomService
from app.services.realtime.chat_service import ChatService


@pytest.mark.asyncio
async def test_get_members_carries_avatar_fields(
    async_db: AsyncSession,
    async_test_repo: Repository,
    async_test_user: User,
):
    room = await RoomService.create_room(async_db, async_test_repo.id, "general", async_test_user.id)
    members = await RoomService.get_members(async_db, room.id)
    assert len(members) == 1
    member = members[0]
    assert "full_name" in member
    assert "avatar_url" in member
    assert member["avatar_url"] == async_test_user.avatar_url
    assert member["full_name"] == async_test_user.full_name


@pytest.mark.asyncio
async def test_format_message_carries_avatar_fields(
    async_db: AsyncSession,
    async_test_repo: Repository,
    async_test_user: User,
):
    room = await RoomService.create_room(async_db, async_test_repo.id, "general", async_test_user.id)
    msg = await ChatService.send_message(async_db, room.id, async_test_user.id, "hello")
    assert "sender_full_name" in msg
    assert "sender_avatar_url" in msg
    assert msg["sender_avatar_url"] == async_test_user.avatar_url
    assert msg["sender_full_name"] == async_test_user.full_name

    # 历史消息分页（get_messages 走内联 dict，与 _format_message 分属两条路径）
    page = await ChatService.get_messages(async_db, room.id, async_test_user.id)
    assert page["messages"][0]["sender_avatar_url"] == async_test_user.avatar_url
    assert page["messages"][0]["sender_full_name"] == async_test_user.full_name
