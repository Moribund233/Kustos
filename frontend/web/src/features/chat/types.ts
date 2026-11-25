import type { AvatarTone } from "@/components/kit/kit";

/**
 * 聊天领域类型。
 *
 * 前半是后端 DTO（schema 未建模，字段按控制器/服务层实际返回断言），
 * 后半是渲染层视图模型。实时通道推来的消息与 REST 拉到的消息同构，
 * 两端共用同一份 DTO。
 */

/* ------------------------------------------------------------------ */
/* 后端 DTO                                                            */
/* ------------------------------------------------------------------ */

/** GET /api/v1/rooms 的房间项（room_controller.list_rooms）。 */
export interface RoomDto {
  id: string;
  repository_id: string | null;
  name: string;
  topic: string | null;
  is_active: boolean;
  created_at: string | null;
}

/**
 * 软删标记（服务端写在 ChatMessage.metadata_.deletion，随消息 DTO 下发）。
 * kind=deleted 的整条隐藏；kind=revoked 的在聊天流居中提示由谁撤回。
 */
export interface MessageDeletionDto {
  kind: "deleted" | "revoked";
  actor_id: string;
  actor_username: string;
}

/** 房间消息项（ChatService._format_message）。 */
export interface RoomMessageDto {
  id: string;
  room_id: string;
  sender_id: string;
  sender_username: string;
  /** 头像/昵称元数据：用户上传过头像时不再回落首字母块。 */
  sender_full_name?: string | null;
  sender_avatar_url?: string | null;
  message_type: string;
  content: string;
  reply_to: string | null;
  edited_at: string | null;
  created_at: string | null;
  /** 表情聚合：按 emoji 汇总人数，active 表示自己是否已回应。 */
  reactions?: { emoji: string; count: number; active: boolean }[];
  /** 软删方式；旧数据无此字段时按 content=[deleted] 兜底为删除。 */
  deletion?: MessageDeletionDto | null;
}

/** GET /api/v1/rooms/{room_id}/messages 的分页响应（ChatService.get_messages）。 */
export interface MessagesPage {
  messages: RoomMessageDto[];
  has_more: boolean;
  next_before: string | null;
}

/** GET /api/v1/rooms/unread 的计数项（ChatService.get_unread_counts）。 */
export interface UnreadDto {
  room_id: string;
  unread_count: number;
}

/** GET /api/v1/rooms/{room_id}/members 的成员项（RoomService.get_members）。 */
export interface RoomMemberDto {
  id: string;
  room_id: string;
  user_id: string;
  username: string;
  /** 昵称与头像地址：展示真实头像时用。 */
  full_name?: string | null;
  avatar_url?: string | null;
  role: string;
  joined_at: string | null;
  is_muted: boolean;
  is_bot: boolean;
}

/** GET /api/v1/dm 的私聊项（RoomService.list_dm_rooms + 未读补充）。 */
export interface DmRoomDto {
  room_id: string;
  room_name: string;
  room_type: string;
  peer_user_id: string;
  peer_username: string;
  created_at: string | null;
  unread_count: number;
}

/* ------------------------------------------------------------------ */
/* 频道侧栏                                                            */
/* ------------------------------------------------------------------ */

export interface ChatRoom {
  /** REST: GET /api/v1/rooms 的房间 id。 */
  id: string;
  name: string;
  unread?: number;
  active?: boolean;
}

export interface ChatRoomGroup {
  repo: string;
  /** 含当前仓库（或选中房间）的分组在侧栏高亮。 */
  active?: boolean;
  rooms: ChatRoom[];
}

/* ------------------------------------------------------------------ */
/* 消息流                                                              */
/* ------------------------------------------------------------------ */

export interface ChatMessage {
  id: string;
  author: string;
  initials: string;
  tone: AvatarTone;
  /** 真实头像地址（有则优先于首字母块）。 */
  avatarUrl?: string | null;
  fullName?: string | null;
  /** Agent 身份：机器人头像 + 琥珀消息体。 */
  bot?: boolean;
  /** 当前用户自己的消息。 */
  me?: boolean;
  time: string;
  /** Markdown 原文；@kustos-agent 提及在 Markdown 渲染时着成胶囊。 */
  body: string;
  /** 被回复消息的 ID（回复消息独有）。 */
  replyTo?: string | null;
  /** 编辑时间（编辑过的消息展示「已编辑」标记）。 */
  editedAt?: string | null;
  /** 已删除（整条隐藏）：内容被替换为占位文本，不再渲染。 */
  isDeleted?: boolean;
  /** 已撤回：整条消息折叠为居中的「XX 撤回了一条消息」提示。 */
  isRevoked?: boolean;
  /** 撤回操作者用户名，供居中提示展示。 */
  revokedBy?: string;
  /** 表情回应聚合；空表示还没有人回应。 */
  reactions?: { emoji: string; count: number; active: boolean }[];
}
