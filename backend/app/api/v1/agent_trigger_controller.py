"""Agent 触发器 REST 控制器（"值守"规则的配置入口）。

Service 层见 ``app/services/agent/triggers.py``：把 push / build_failed /
schedule 三类事件映射为**只读** Agent 作业（``origin="trigger"``），结论回帖
到目标房间。本控制器只暴露规则 CRUD，不含派发。

端点（仓库级）::

    GET    /{repo_id}/agent/triggers          规则列表（router 级读守卫）
    POST   /{repo_id}/agent/triggers          新建规则（REPO_WRITE）
    PATCH  /{repo_id}/agent/triggers/{id}     改启用态/模板/房间/节流（REPO_WRITE）
    DELETE /{repo_id}/agent/triggers/{id}     删除规则（REPO_WRITE）

响应一律走 Pydantic ``response_model``（不是裸 dict），这样 OpenAPI 才有
具体 schema，前端 ``pnpm api:generate`` 生成的类型不是 ``unknown``。
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.guards import require_repo_permission, require_repo_read
from app.api.prefixes import get_route_prefix
from app.core.exception import NotFoundException
from app.core.permissions import Action
from app.models.agent_trigger import VALID_EVENT_TYPES
from app.models.async_db import get_async_db
from app.models.user import User
from app.services.agent.triggers import AgentTriggerService

router = APIRouter(
    prefix=get_route_prefix("repositories"),
    tags=["agent-triggers"],
    dependencies=[Depends(require_repo_read())],
)


class TriggerResponse(BaseModel):
    """单条触发规则（响应模型，字段与 ORM 一一对应）。"""

    id: uuid.UUID
    repository_id: uuid.UUID
    event_type: str
    enabled: bool
    target_room_id: Optional[uuid.UUID] = None
    prompt_template: str
    min_interval_seconds: int
    last_fired_at: Optional[datetime] = None
    created_by: Optional[uuid.UUID] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class TriggerListResponse(BaseModel):
    triggers: list[TriggerResponse]


class CreateTriggerRequest(BaseModel):
    event_type: str = Field(
        ..., description=f"触发事件类型，可选值：{', '.join(VALID_EVENT_TYPES)}"
    )
    prompt_template: str = Field(..., min_length=1, description="prompt 模板（支持 {branch}/{sha} 等占位）")
    target_room_id: Optional[uuid.UUID] = Field(None, description="结论回帖的房间；None=不回帖")
    min_interval_seconds: int = Field(0, ge=0, description="同一规则两次触发的最小间隔（秒，0=不节流）")
    enabled: bool = Field(True, description="是否启用")

    @field_validator("event_type")
    @classmethod
    def _check_event_type(cls, v: str) -> str:
        if v not in VALID_EVENT_TYPES:
            raise ValueError(f"未知事件类型: {v}（可选：{', '.join(VALID_EVENT_TYPES)}）")
        return v


class UpdateTriggerRequest(BaseModel):
    """部分更新：未出现的字段不动；显式 null 表示清空该字段。"""

    enabled: Optional[bool] = Field(None, description="启用/禁用")
    prompt_template: Optional[str] = Field(None, min_length=1, description="prompt 模板")
    target_room_id: Optional[uuid.UUID] = Field(None, description="回帖房间；传 null 清空")
    min_interval_seconds: Optional[int] = Field(None, ge=0, description="节流间隔（秒）")


def _trigger_dict(trig) -> dict:
    return {
        "id": trig.id,
        "repository_id": trig.repository_id,
        "event_type": trig.event_type,
        "enabled": trig.enabled,
        "target_room_id": trig.target_room_id,
        "prompt_template": trig.prompt_template,
        "min_interval_seconds": trig.min_interval_seconds,
        "last_fired_at": trig.last_fired_at,
        "created_by": trig.created_by,
        "created_at": trig.created_at,
        "updated_at": trig.updated_at,
    }


@router.get("/{repo_id}/agent/triggers", response_model=TriggerListResponse)
async def list_agent_triggers(
    repo_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    trigs = await AgentTriggerService().list_triggers(db, repo_id)
    return {"triggers": [_trigger_dict(t) for t in trigs]}


@router.post("/{repo_id}/agent/triggers", response_model=TriggerResponse)
async def create_agent_trigger(
    repo_id: uuid.UUID,
    body: CreateTriggerRequest,
    _=Depends(require_repo_permission(Action.REPO_WRITE, "manage agent triggers")),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    trig = await AgentTriggerService().create_trigger(
        db,
        repo_id,
        event_type=body.event_type,
        prompt_template=body.prompt_template,
        target_room_id=body.target_room_id,
        min_interval_seconds=body.min_interval_seconds,
        created_by=current_user.id,
        enabled=body.enabled,
    )
    return _trigger_dict(trig)


@router.patch("/{repo_id}/agent/triggers/{trigger_id}", response_model=TriggerResponse)
async def update_agent_trigger(
    repo_id: uuid.UUID,
    trigger_id: uuid.UUID,
    body: UpdateTriggerRequest,
    _=Depends(require_repo_permission(Action.REPO_WRITE, "manage agent triggers")),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    trig = await AgentTriggerService().update_trigger(
        db, repo_id, trigger_id, body.model_dump(exclude_unset=True)
    )
    if trig is None:
        raise NotFoundException(detail="Trigger not found", error_code="trigger_not_found")
    return _trigger_dict(trig)


@router.delete("/{repo_id}/agent/triggers/{trigger_id}", response_model=TriggerResponse)
async def delete_agent_trigger(
    repo_id: uuid.UUID,
    trigger_id: uuid.UUID,
    _=Depends(require_repo_permission(Action.REPO_WRITE, "manage agent triggers")),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    trig = await AgentTriggerService().delete_trigger(db, trigger_id, repository_id=repo_id)
    if trig is None:
        raise NotFoundException(detail="Trigger not found", error_code="trigger_not_found")
    return _trigger_dict(trig)
