"""server-plane 只读工具注册入口。

领域实现位于 tools/ 子包；这里只负责汇总注册，保持 ``load_server_tools`` 幂等。
"""
from app.services.agent.tools import build, chat, code, collab, git, review

_LOADED = False


def load_server_tools() -> None:
    """注册 server-plane 只读工具（幂等）"""
    global _LOADED
    if _LOADED:
        return
    _LOADED = True
    for module in (code, collab, chat, git, review, build):
        module.register()
    from app.services.agent.tools_write import load_write_tools

    load_write_tools()
