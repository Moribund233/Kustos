import { Bell, Bot, BookOpen, PanelLeft, Plus, Search, Zap } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { Lamp } from "@/components/kit/kit";
import { SkeletonRows } from "@/components/kit/skeletons";
import { RepoSwitcher } from "@/components/layout/repo-switcher";
import { CreateRepositoryDialog } from "@/features/repository/components/create-repository-dialog";
import { api } from "@/lib/api/client";
import { formatRelative } from "@/lib/datetime/format";
import { repoSegmentHref, useRepoBase } from "@/lib/repo-route";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";
import { useApiQuery } from "@/lib/api/hooks";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** 站内通知（GET /api/v1/notifications 的列表项，按后端模型取字段）。 */
interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
  /** 服务端补的跳转字段：不保证存在（查询失败时退化为不可跳转）。 */
  repository_path?: string | null;
  target_type?: string | null;
  target_number?: string | null;
}

/**
 * 通知 → 站内地址。
 *
 * PR 与 Issue 都是「列表页 + 查询参数选中」（`?pr=<哈希>` / `?issue=<哈希>`），没有独立的
 * 详情路由，因此拼出来的是列表页加参数。缺字段时返回 null：宁可不可点，
 * 也不要跳到一个空页面。
 */
function notificationHref(item: NotificationItem): string | null {
  const base = item.repository_path;
  const number = item.target_number;
  if (!base || number == null) return null;
  if (item.target_type === "pull_request") return `/${base}/pull-requests?pr=${number}`;
  if (item.target_type === "issue") return `/${base}/issues?issue=${number}`;
  return null;
}

/**
 * 通知类型的图标与色调映射；未知类型回落到中性。
 *
 * 键取自后端真正会写入的 `type`：目前服务端只有请求评审会落库
 * （`pr_review_request_service` 写 `review_requested`），模型注释里另列了
 * `pull_request` / `issue` / `review` / `comment`，一并留着以便有人接上。
 */
const NOTIF_STYLE: Record<string, { icon: typeof Bot; tone: string }> = {
  pr: { icon: BookOpen, tone: "text-amber bg-amber/10" },
  pull_request: { icon: BookOpen, tone: "text-amber bg-amber/10" },
  review: { icon: BookOpen, tone: "text-amber bg-amber/10" },
  review_requested: { icon: BookOpen, tone: "text-amber bg-amber/10" },
  issue: { icon: Zap, tone: "text-sky bg-sky/10" },
  comment: { icon: Zap, tone: "text-sky bg-sky/10" },
  agent: { icon: Bot, tone: "text-amber bg-amber/10" },
  mention: { icon: Bell, tone: "text-sage bg-sage/10" },
};

/** 平台感知的搜索快捷键文案。 */
function useSearchShortcut() {
  const [label, setLabel] = useState("Ctrl K");
  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform || "")) setLabel("⌘ K");
  }, []);
  return label;
}

/**
 * 顶栏：侧栏折叠 + 仓库切换器 + 全局搜索 + Agent 状态 + 通知 / 新建。
 * 账号与语言入口在侧栏底部（对齐原型）。
 *
 * 面包屑已移除：页面标题与 RepoTabs 足够定位，顶栏只留仓库上下文。
 * 搜索触发命令面板（状态在 ui-store，与 Ctrl/⌘+K 共用一个开关）；
 * 通知来自站内信接口。
 */
export function Topbar() {
  const { t } = useTranslation();
  const setPaletteOpen = useUiStore((state) => state.setPaletteOpen);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const shortcut = useSearchShortcut();
  const queryClient = useQueryClient();
  const [createRepoOpen, setCreateRepoOpen] = useState(false);
  /** 通知弹层开合：点击一条后要主动关掉，因此受控。 */
  const [notifOpen, setNotifOpen] = useState(false);
  const navigate = useNavigate();
  // 新建 Issue / PR 落在当前仓库的同名子页；实例级页面上回落到最近仓库
  const repoBase = useRepoBase();

  const { data: notifications, isPending: notificationsPending } = useApiQuery<NotificationItem[]>({
    queryKey: ["notifications"],
    queryFn: async () => {
      // 分页参数是 `skip`/`limit`（不是 `page`）；响应体是
      // `{ notifications, total }`——不是通用的 `{ items }` 分页壳。
      // 按 `items` 取会永远拿到 undefined，铃铛便一直是空的。
      const res = await api.GET("/api/v1/notifications", { params: { query: { skip: 0, limit: 20 } } });
      const payload = res.data as { notifications?: NotificationItem[] } | undefined;
      return payload?.notifications ?? [];
    },
  });

  const unread = (notifications ?? []).filter((item) => !item.is_read).length;

  /** 全部已读：服务端标记后本地失效通知缓存。 */
  const markAllRead = async () => {
    await api.POST("/api/v1/notifications/read-all", {});
    await queryClient.invalidateQueries({ queryKey: ["notifications"] });
    toast.success(t("common.allMarkedRead"));
  };

  return (
    <header className="border-edge-1 bg-ink-950/80 sticky top-0 z-40 flex h-14 shrink-0 items-center gap-4 border-b px-7 backdrop-blur-[16px] saturate-[1.05] after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-px after:bg-[linear-gradient(90deg,transparent,rgba(242,174,91,0.12),transparent)] after:content-['']">
      {/* 侧边栏折叠：原型顶栏最左侧的面板按钮 */}
      <button
        type="button"
        aria-label={t("nav.toggleSidebar")}
        aria-pressed={sidebarCollapsed}
        onClick={toggleSidebar}
        className="text-muted-2 hover:text-bone hover:bg-ink-800 grid size-[30px] shrink-0 place-items-center rounded-md transition-colors"
      >
        <PanelLeft className="size-[15px]" aria-hidden="true" />
      </button>

      {/* 仓库切换器：常驻，折叠与否、停在哪个子页都能看到当前仓库 */}
      <RepoSwitcher onCreateRepository={() => setCreateRepoOpen(true)} />

      {/* 全局搜索 */}
      <button
        type="button"
        aria-label={t("nav.searchKustos")}
        onClick={() => setPaletteOpen(true)}
        className="border-edge-1 bg-ink-800/55 hover:border-edge-2 hover:text-muted flex h-8 w-[310px] items-center gap-2 rounded-md border px-2.5 text-left text-xs text-muted-2 transition-colors hover:bg-ink-800"
      >
        <Search className="size-[15px]" aria-hidden="true" />
        <span className="truncate">{t("command.placeholder")}</span>
        <KbdHint>{shortcut}</KbdHint>
      </button>

      <div className="ml-auto flex items-center gap-2">
        {/* Agent 状态胶囊 */}
        <Link
          to="/agent"
          className="border-amber/[0.24] bg-amber/[0.07] hover:border-amber/[0.42] hover:bg-amber/[0.13] text-amber-2 flex h-[30px] items-center gap-[7px] whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition-colors"
        >
          <Lamp tone="warn" live />
          <span>
            <strong className="text-bone font-semibold">{t("nav.agent")}</strong>
          </span>
        </Link>

        {/* 通知 */}
        <Popover open={notifOpen} onOpenChange={setNotifOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("nav.notifications")}
              className="border-edge-1 hover:bg-ink-750/60 hover:text-bone relative grid size-[30px] place-items-center rounded-md border text-muted transition-colors"
            >
              <Bell className="size-[17px]" aria-hidden="true" />
              {unread > 0 ? (
                <span
                  aria-hidden="true"
                  className="border-ink-950 bg-amber absolute top-[5px] right-1 size-[5px] rounded-full border shadow-[0_0_7px_rgba(242,174,91,0.7)]"
                />
              ) : null}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[350px] overflow-hidden rounded-[10px] p-0">
            <div className="border-edge-1 flex items-center gap-2.5 border-b px-[13px] py-3">
              <h3 className="text-sm font-semibold">{t("nav.notifications")}</h3>
              {unread > 0 ? (
                <button
                  type="button"
                  className="text-muted-2 hover:text-bone ml-auto text-xs transition-colors"
                  onClick={() => void markAllRead()}
                >
                  {t("common.markAllRead")}
                </button>
              ) : null}
            </div>
            <div className="max-h-[380px] overflow-y-auto">
              {/* 通知尚未到达时不能先说「暂无通知」：弹层一开一合就落在空态上，
                  用户会以为真的没有新消息 */}
              {notificationsPending ? (
                <div className="px-[13px] py-2">
                  <SkeletonRows rows={3} leading="glyph" meta={false} rowClassName="px-0 py-2.5" />
                </div>
              ) : (notifications ?? []).length === 0 ? (
                <p className="text-muted-2 px-[13px] py-8 text-center text-xs">{t("common.noNotifications")}</p>
              ) : (
                (notifications ?? []).map((notif) => {
                  const style = NOTIF_STYLE[notif.type] ?? { icon: Bell, tone: "text-sky bg-sky/10" };
                  return (
                    <button
                      key={notif.id}
                      type="button"
                      className={cn(
                        "hover:bg-ink-750/50 flex w-full gap-2.5 border-edge-1 border-b px-[13px] py-[11px] text-left transition-colors last:border-b-0",
                        !notif.is_read && "bg-amber/[0.025]",
                      )}
                      onClick={() => {
                        if (!notif.is_read) {
                          void api.PATCH("/api/v1/notifications/{notification_id}/read", {
                            params: { path: { notification_id: notif.id } },
                          });
                        }
                        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
                        const href = notificationHref(notif);
                        if (href) {
                          setNotifOpen(false);
                          void navigate(href);
                        }
                      }}
                    >
                      <span className={cn("grid size-[25px] shrink-0 place-items-center rounded-full", style.tone)}>
                        <style.icon className="size-[13px]" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <p className="text-bone-2 text-xs leading-[1.45]">
                          {notif.title}
                          {!notif.is_read ? (
                            <span aria-hidden="true" className="bg-amber ml-1.5 inline-block size-1 rounded-full align-[2px]" />
                          ) : null}
                        </p>
                        <p className="text-muted mt-0.5 text-xs leading-[1.4]">{notif.message}</p>
                        <time className="text-muted-2 mt-0.5 block font-mono text-2xs">
                          {formatRelative(notif.created_at)}
                        </time>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </PopoverContent>
        </Popover>

        {/* 新建 */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 inline-flex h-[27px] items-center gap-[7px] whitespace-nowrap rounded-md border px-2.5 text-xs font-semibold text-ink-950 transition-colors"
            >
              <Plus className="size-[13px]" aria-hidden="true" />
              {t("common.newAction")}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[214px]">
            <DropdownMenuLabel className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
              {t("common.create")}
            </DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setCreateRepoOpen(true)}>
              <Plus className="text-muted-2 size-[14px]" aria-hidden="true" />
              {t("nav.newRepository")}
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to={{ pathname: repoSegmentHref(repoBase, "issues"), search: "?new=1" }}>
                <Zap className="text-muted-2 size-[14px]" aria-hidden="true" />
                {t("nav.newIssue")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to={{ pathname: `${repoSegmentHref(repoBase, "pull-requests")}/new`, search: "" }}>
                <BookOpen className="text-muted-2 size-[14px]" aria-hidden="true" />
                {t("nav.newPullRequest")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/agent">
                <Bot className="text-muted-2 size-[14px]" aria-hidden="true" />
                {t("nav.newAgentRun")}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

      </div>

      <CreateRepositoryDialog open={createRepoOpen} onOpenChange={setCreateRepoOpen} />
    </header>
  );
}

function KbdHint({ children }: { children: string }) {
  return (
    <kbd className="border-edge-2 text-muted-2 ml-auto inline-flex h-[18px] items-center whitespace-nowrap rounded border bg-ink-950/45 px-[5px] font-mono text-2xs leading-none">
      {children}
    </kbd>
  );
}
