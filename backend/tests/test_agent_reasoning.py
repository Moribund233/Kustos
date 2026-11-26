"""模型思考过程：provider 解析后落为独立步骤。"""
import pytest

from app.services.agent.providers import ModelReply, ToolCallRequest
from app.services.agent.runtime import STEP_REASONING, AgentRuntime, RunStatus
from app.services.agent.tool_registry import ToolContext


class _ReasoningProvider:
    async def complete(self, messages, tools, *, on_delta=None):  # noqa: ARG002
        return ModelReply(content="答案", reasoning="我会先查看文件", tool_calls=[])


class _LoopProvider:
    """每轮都发同一个工具调用，用于把作业推到最大步数上限。"""

    async def complete(self, messages, tools, *, on_delta=None, on_reasoning_delta=None):  # noqa: ARG002
        return ModelReply(
            content=None,
            tool_calls=[ToolCallRequest(id="loop", name="_echo_test", arguments={"x": 1})],
            usage={"total_tokens": 3, "prompt_tokens": 2, "completion_tokens": 1},
        )


@pytest.mark.asyncio
async def test_max_steps_keeps_partial_usage(async_db, async_test_user, async_test_repo):
    """被步数上限截断的作业也要把已花 token 带出来，供失败落库。"""
    from app.services.agent.runtime import MaxStepsExceeded
    from app.services.agent.tool_registry import ToolContext
    from app.services.agent.tools_server import load_server_tools

    load_server_tools()
    ctx = ToolContext(
        db=async_db,
        repository_id=async_test_repo.id,
        user_id=async_test_user.id,
        allow_write=False,
    )

    with pytest.raises(MaxStepsExceeded) as exc:
        await AgentRuntime(provider=_LoopProvider(), max_steps=2).run(ctx, "loop")

    assert exc.value.tokens_used == 6
    assert exc.value.prompt_tokens == 4
    assert exc.value.completion_tokens == 2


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
