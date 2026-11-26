"""模型思考过程：provider 解析后落为独立步骤。"""
import pytest

from app.services.agent.providers import ModelReply
from app.services.agent.runtime import STEP_REASONING, AgentRuntime, RunStatus
from app.services.agent.tool_registry import ToolContext


class _ReasoningProvider:
    async def complete(self, messages, tools, *, on_delta=None):  # noqa: ARG002
        return ModelReply(content="答案", reasoning="我会先查看文件", tool_calls=[])


@pytest.mark.asyncio
async def test_reasoning_becomes_a_step(async_db, async_test_user, async_test_repo):
    """有思考内容时单独落一条 reasoning 步骤，正文仍作为回答。"""
    captured = []

    async def on_step(step_type, name, content, data):
        captured.append((step_type, content))

    ctx = ToolContext(
        db=async_db,
        repository_id=async_test_repo.id,
        user_id=async_test_user.id,
        allow_write=False,
    )
    outcome = await AgentRuntime(provider=_ReasoningProvider()).run(ctx, "问题", on_step)

    assert outcome.status == RunStatus.ANSWERED
    assert (STEP_REASONING, "我会先查看文件") in captured
    assert captured[-1] == ("assistant", "答案")
