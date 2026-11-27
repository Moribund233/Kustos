"""
Issue 标签控制器层。

`/labels` 一族端点是 **Issue 标签**（`labels` / `issue_labels` 表，模型 `Label`）
的唯一 HTTP 入口，业务逻辑全部走 `issue_service` 的标签函数。

历史缺陷（2026-11 修复）：本控制器曾接在 `label_service` 上，而它写的是
`repo_label_definitions`（`RepoLabel`，「给仓库本身打标签」的另一套半成品
概念）；issue 的标签关联却按 `Label.id` 校验。两套 id 互不相通，导致
「HTTP 建的标签挂不上 issue、编辑弹窗保存静默清空标签」。`label_service` 与
`RepoLabel` 模型保留为仓库级标签概念，但当前没有任何 HTTP 路由使用它。
"""
from typing import Optional
import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.prefixes import get_route_prefix
from app.core.permissions import Action
from app.api.guards import require_repo_action, require_repo_read
from app.models.async_db import get_async_db
from app.models.user import User
from app.services.collaboration.issue_service import (
    list_labels as service_list_labels,
    create_label as service_create_label,
    update_label as service_update_label,
    delete_label as service_delete_label,
    add_label_to_issue as service_add_label_to_issue,
    remove_label_from_issue as service_remove_label_from_issue,
)

# router 级读可见性：缺仓/不可见在进入端点前裁决（404/403）
router = APIRouter(
    prefix=get_route_prefix("repositories"), tags=["issue-labels"],
    dependencies=[Depends(require_repo_read())],
)


class LabelCreateRequest(BaseModel):
    """创建标签请求体。color 缺省与历史行为一致（#cccccc）。"""
    name: str = Field(..., min_length=1, max_length=50, description="标签名称")
    color: Optional[str] = Field("#cccccc", max_length=7, description="十六进制颜色")
    description: Optional[str] = Field(None, max_length=255, description="标签描述")


class LabelUpdateRequest(BaseModel):
    """更新标签请求体；只改传入的键。"""
    name: Optional[str] = Field(None, min_length=1, max_length=50, description="新名称")
    color: Optional[str] = Field(None, max_length=7, description="新颜色")
    description: Optional[str] = Field(None, max_length=255, description="新描述")


class LabelIssueRequest(BaseModel):
    """给 Issue 加/移标签的请求体。"""
    issue_number: str = Field(..., min_length=8, max_length=32, pattern=r"^[0-9a-f]+$", description="Issue 编号")


@router.get("/{repo_id}/labels")
async def get_labels(
    repo_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
):
    return await service_list_labels(db, repo_id)


@router.post("/{repo_id}/labels", status_code=201)
async def create_label(
    repo_id: uuid.UUID,
    data: LabelCreateRequest,
    db: AsyncSession = Depends(get_async_db),
    _perm: None = Depends(require_repo_action(Action.LABEL_MANAGE, "create labels")),
):
    return await service_create_label(
        db, repo_id, data.name, data.color or "#cccccc", data.description
    )


@router.put("/{repo_id}/labels/{label_id}")
async def update_label(
    repo_id: uuid.UUID,
    label_id: uuid.UUID,
    data: LabelUpdateRequest,
    db: AsyncSession = Depends(get_async_db),
    _perm: None = Depends(require_repo_action(Action.LABEL_MANAGE, "update labels")),
):
    return await service_update_label(
        db, repo_id, label_id, data.name, data.color, data.description
    )


@router.delete("/{repo_id}/labels/{label_id}")
async def delete_label(
    repo_id: uuid.UUID,
    label_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    _perm: None = Depends(require_repo_action(Action.LABEL_MANAGE, "delete labels")),
):
    await service_delete_label(db, repo_id, label_id)
    return {"message": "Label deleted"}


# add/remove 是「issue 参与者」级操作（作者或管理员，issue_service 内部裁决），
# 与 PATCH /issues/{n} 的标签写路径同权；LABEL_MANAGE 只约束标签定义本身。
@router.post("/{repo_id}/labels/{label_id}/add")
async def add_label_to_issue(
    repo_id: uuid.UUID,
    label_id: uuid.UUID,
    data: LabelIssueRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    return await service_add_label_to_issue(
        db, repo_id, data.issue_number, label_id, current_user.id
    )


@router.post("/{repo_id}/labels/{label_id}/remove")
async def remove_label_from_issue(
    repo_id: uuid.UUID,
    label_id: uuid.UUID,
    data: LabelIssueRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    return await service_remove_label_from_issue(
        db, repo_id, data.issue_number, label_id, current_user.id
    )
