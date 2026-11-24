"""通知收件人解析

事件点只需要说「这件事发生在哪个仓库、谁不该收到」，收件人集合在这里统一算。

两条来源：
- ``watchers``：显式关注了仓库的人（``watch_service.watch_repository``），
  意愿最强，所以「仓库发生了什么事」这类广播型通知只发给他们；
- ``members``：仓库成员（owner / developer / viewer），用于**定向**通知——
  开 Issue 指派给某人、评审提交给作者——这类通知的收件人是从动作本身推出来的，
  不该因为对方没点「关注」就漏掉。

为什么不合并成一个函数：广播和定向的收件人规则不同。合并后会变成「开一个 PR
就给全部成员各发一条」，人一多就是消息轰炸；反过来「指派给你却因为你没关注
仓库而收不到」同样说不过去。两个函数各自表达一种意图，调用点自己选。
"""
import logging
import re
import uuid
from typing import Iterable, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.repository import Repository
from app.models.repository_member import RepositoryMember
from app.models.user import User
from app.models.watcher import Watcher

logger = logging.getLogger(__name__)

# ``@username``：用户名允许字母数字与 ``_`` ``-`` ``.``（与注册校验一致），
# 前面不能是单词字符，否则 ``foo@bar.com`` 里的 ``@bar`` 会被误当成提及。
_MENTION_RE = re.compile(r"(?<![\w.@])@([A-Za-z0-9_.-]{1,64})")


async def resolve_watchers(
    db: AsyncSession,
    repository_id: uuid.UUID,
    exclude_user_id: Optional[uuid.UUID] = None,
) -> List[uuid.UUID]:
    """仓库关注者（可选排除某人，通常是动作发起者）。"""
    stmt = select(Watcher.user_id).filter(Watcher.repository_id == repository_id)
    if exclude_user_id is not None:
        stmt = stmt.filter(Watcher.user_id != exclude_user_id)
    result = await db.execute(stmt)
    return list(result.scalars())


async def resolve_members(
    db: AsyncSession,
    repository_id: uuid.UUID,
    exclude_user_id: Optional[uuid.UUID] = None,
) -> List[uuid.UUID]:
    """仓库在册成员；停用账号不投递（他们登不上，通知只会堆在库里）。"""
    stmt = (
        select(RepositoryMember.user_id)
        .join(User, User.id == RepositoryMember.user_id)
        .filter(
            RepositoryMember.repository_id == repository_id,
            RepositoryMember.is_active == True,  # noqa: E712
            User.is_active == True,  # noqa: E712
        )
    )
    if exclude_user_id is not None:
        stmt = stmt.filter(RepositoryMember.user_id != exclude_user_id)
    result = await db.execute(stmt)
    return list(result.scalars())


async def resolve_recipients(
    db: AsyncSession,
    repository_id: uuid.UUID,
    explicit: Iterable[uuid.UUID] = (),
    include_watchers: bool = False,
    exclude_user_id: Optional[uuid.UUID] = None,
) -> List[uuid.UUID]:
    """把「明确指名的人」与「仓库关注者」合成去重后的收件人列表。

    Args:
        explicit: 由动作本身推出的人（issue 指派人、PR 作者、父评论作者…）
        include_watchers: 广播型事件置 True（开 PR、合并、发版）
        exclude_user_id: 动作发起者——不给自己发自己刚做的事

    Returns:
        去重后的 user_id 列表；发起者与 ``None`` 已被剔除
    """
    people = {uid for uid in explicit if uid is not None}
    if include_watchers:
        people.update(await resolve_watchers(db, repository_id, exclude_user_id))
    if exclude_user_id is not None:
        people.discard(exclude_user_id)
    return list(people)


async def parse_mentions(
    db: AsyncSession,
    text: Optional[str],
    repository_id: Optional[uuid.UUID] = None,
) -> List[uuid.UUID]:
    """从正文里解析 ``@username``，返回对应用户 id。

    只认仓库成员（或仓库 owner）：正文里写 ``@someone`` 不等于可以给站内任意
    账号推送——否则任何人只要在评论里 @ 一下就能给全站用户发消息。

    Args:
        text: 评论文本；None 或空返回空列表
        repository_id: 限定的仓库；为 None 时不限（仅用于没有仓库上下文的场合）

    Returns:
        去重后的 user_id 列表（保持首次出现顺序）
    """
    if not text:
        return []

    names = []
    seen = set()
    for name in _MENTION_RE.findall(text):
        lowered = name.lower()
        if lowered in seen:
            continue
        seen.add(lowered)
        names.append(name)
    if not names:
        return []

    stmt = select(User.id, User.username).filter(
        User.username.in_(names), User.is_active == True  # noqa: E712
    )
    if repository_id is not None:
        # 只认仓库成员（和 owner）：正文里写 ``@someone`` 不等于可以给站内任意
        # 账号推送，否则任何人在评论里 @ 一下就能给全站用户发消息。
        # owner 未必有 RepositoryMember 行，单查成员表会把仓库主自己漏掉。
        member_ids = select(RepositoryMember.user_id).filter(
            RepositoryMember.repository_id == repository_id,
            RepositoryMember.is_active == True,  # noqa: E712
        )
        owner_ids = select(Repository.owner_id).filter(Repository.id == repository_id)
        stmt = stmt.filter(User.id.in_(member_ids.union(owner_ids)))

    result = await db.execute(stmt)
    by_name = {username.lower(): user_id for user_id, username in result.all()}

    # 保持正文里首次出现的顺序：@ 的先后在讨论里有意义
    ordered: List[uuid.UUID] = []
    for name in names:
        user_id = by_name.get(name.lower())
        if user_id is not None and user_id not in ordered:
            ordered.append(user_id)
    return ordered
