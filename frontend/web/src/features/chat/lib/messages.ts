import type { MessagesPage, RoomMessageDto } from "@/features/chat/types";

/**
 * 消息缓存合并。
 *
 * 缓存里的 messages 是倒序（最新在前）。同 id 视为编辑，原位替换；新 id
 * 插入后按 created_at 重排——广播帧与自己的 ack 可能乱序到达，单纯前插会
 * 出现「自己的消息排在别人后面」。
 */

/**
 * 同 id 替换时，沿用旧消息里缺失的字段。
 *
 * 删除/撤回的本地占位帧只带 id 与 "[deleted]"，缺时间戳与发送者；服务端软删
 * 只改 content 与 message_type，行里的 created_at 等原样保留。若不补齐，占位帧
 * 会因为没有时间戳而被排到列表最前（冒充最新消息），作者与时间也显示为空。
 */
function inheritMissing(incoming: RoomMessageDto, previous: RoomMessageDto): RoomMessageDto {
  return {
    ...previous,
    ...incoming,
    created_at: incoming.created_at ?? previous.created_at,
    edited_at: incoming.edited_at ?? previous.edited_at,
    reply_to: incoming.reply_to ?? previous.reply_to,
    sender_id: incoming.sender_id || previous.sender_id,
    sender_username: incoming.sender_username || previous.sender_username,
    sender_full_name: incoming.sender_full_name ?? previous.sender_full_name,
    sender_avatar_url: incoming.sender_avatar_url ?? previous.sender_avatar_url,
  };
}

/**
 * 把一条实时消息并入缓存页。
 *
 * @param page 现有缓存页；未加载时为 undefined
 * @param incoming 实时帧里的消息体
 * @returns 合并后的缓存页
 */
export function mergeMessage(page: MessagesPage | undefined, incoming: RoomMessageDto): MessagesPage {
  if (!page) return { messages: [incoming], has_more: false, next_before: null };
  const index = page.messages.findIndex((item) => item.id === incoming.id);
  const messages =
    index >= 0
      ? page.messages.map((item, position) =>
          position === index ? inheritMissing(incoming, item) : item,
        )
      : [incoming, ...page.messages];
  // 缺时间戳的消息按最旧处理（留在列表末尾），不排到最前冒充最新
  messages.sort((a, b) => {
    if (!a.created_at || !b.created_at) {
      if (a.created_at === b.created_at) return 0;
      return a.created_at ? -1 : 1;
    }
    return b.created_at.localeCompare(a.created_at);
  });
  return { ...page, messages };
}
