import { Languages, LogOut, MoreHorizontal, Shield, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, useNavigate } from "react-router";

import { ToneAvatar } from "@/components/kit/kit";
import { BrandMark } from "@/components/brand/brand-mark";
import { INSTANCE_SECTION, NAV_SECTIONS, type NavItem } from "@/components/layout/nav-sections";
import { cn } from "@/lib/utils";
import { LOCALE_LABELS, normalizeLocale, type Locale } from "@/lib/i18n/locales";
import { setLocale } from "@/lib/i18n";
import { navItemHref, useRepoBase } from "@/lib/repo-route";
import { useAuthStore } from "@/stores/auth-store";
import { useUiStore } from "@/stores/ui-store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** 由用户名推导头像缩写（full_name 优先，取首字母）。 */
function initialsOf(name: string | null | undefined, fallback: string): string {
  const source = (name ?? "").trim();
  if (!source) return fallback.slice(0, 2).toUpperCase();
  return source
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function NavItemRow({ item, to }: { item: NavItem; to: string }) {
  const { t } = useTranslation();
  return (
    <NavLink
      to={to}
      // 精确匹配：仓库可能就叫 admin/agent，前缀匹配会让实例级条目在仓库页上一起亮
      end
      className={({ isActive }) =>
        cn(
          "relative mb-0.5 flex h-[34px] items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors",
          "text-muted hover:bg-ink-750/55 hover:text-bone",
          isActive &&
            "bg-[linear-gradient(90deg,rgba(242,174,91,0.14),rgba(242,174,91,0.025))] text-bone before:absolute before:top-2 before:bottom-2 before:-left-px before:w-0.5 before:rounded-sm before:bg-amber before:shadow-[0_0_12px_rgba(242,174,91,0.55)] before:content-['']",
        )
      }
    >
      <item.icon
        className={cn("size-[18px] shrink-0 text-muted-2", item.badgeAmber && "text-amber")}
        aria-hidden="true"
      />
      <span className="truncate">{t(item.labelKey)}</span>
      {item.badge ? (
        <span
          className={cn(
            "ml-auto rounded-full bg-bone/[0.06] px-1.5 font-mono text-2xs leading-4 text-muted-2",
            item.badgeAmber && "bg-amber/10 text-amber",
            item.id === "admin" &&
              "rounded-full border border-edge-2 bg-transparent px-1.5 text-2xs uppercase tracking-[0.05em]",
          )}
          aria-hidden="true"
        >
          {item.badge}
        </span>
      ) : null}
    </NavLink>
  );
}

function NavGroup({
  label,
  action,
  children,
}: {
  label: string;
  /** 分组标题右侧的操作按钮。 */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <nav aria-label={label} className="mt-[18px]">
      <p className="text-faint flex items-center gap-1 px-2.5 pb-[7px] text-2xs font-semibold tracking-[0.16em] uppercase">
        {label}
        {action ? <span className="ml-auto">{action}</span> : null}
      </p>
      {children}
    </nav>
  );
}

/**
 * 折叠态：垂直居中的图标 dock。
 *
 * 只保留导航图标（含管理员控制台），不重复品牌与展开按钮；
 * 展开由顶栏最左侧的折叠按钮负责，仓库切换则在顶栏切换器里。
 *
 * 用 `fixed` 浮在内容之上，而不是留在横向 flex 里占一列：占列会让顶栏
 * 从 dock 右侧才开始，左上角因此空出一块深色缺口。浮起来后顶栏横跨
 * 整个宽度，主内容区由 AppShell 补同样的左侧内缩，dock 只盖住这圈留白。
 */
function SidebarDock() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.is_admin ?? false;
  const base = useRepoBase();

  const items = [
    ...NAV_SECTIONS.flatMap((section) => section.items),
    ...(isAdmin ? INSTANCE_SECTION.items : []),
  ];

  return (
    <nav
      aria-label={t("nav.toggleSidebar")}
      data-sidebar-dock
      className="border-edge-2 bg-ink-900/85 fixed top-1/2 left-3 z-40 flex h-fit w-[54px] -translate-y-1/2 flex-col items-center gap-1 rounded-xl border p-1.5 shadow-[0_14px_34px_rgba(0,0,0,0.4)] backdrop-blur"
    >
      {items.map((item) => (
        <NavLink
          key={item.id}
          to={navItemHref(item, base)}
          // 同上：实例级路径与 `/:owner/:repo` 头段可能同名，只认精确地址
          end
          title={t(item.labelKey)}
          aria-label={t(item.labelKey)}
          className={({ isActive }) =>
            cn(
              "text-muted-2 hover:bg-ink-800 hover:text-bone grid size-9 place-items-center rounded-lg transition-colors",
              isActive &&
                "bg-[linear-gradient(135deg,rgba(242,174,91,0.16),rgba(242,174,91,0.04))] text-amber shadow-[inset_2px_0_0_rgba(242,174,91,0.9)]",
            )
          }
        >
          <item.icon className="size-[18px]" aria-hidden="true" />
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * 侧栏：品牌 → 实例卡 → 个人/仓库/实例导航 → 底部账号。
 *
 * 仓库不在侧栏里选：它是应用层上下文，切换入口在顶栏。仓库面条目的
 * 目标地址带当前仓库前缀，和页面地址保持同一套 `/:owner/:repo/*` 结构。
 */
export function Sidebar() {
  const { t, i18n } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const navigate = useNavigate();
  const base = useRepoBase();

  const isAdmin = user?.is_admin ?? false;
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);

  const activeLocale = normalizeLocale(i18n.resolvedLanguage ?? i18n.language);
  const nextLocale: Locale = activeLocale === "zh" ? "en" : "zh";

  if (sidebarCollapsed) return <SidebarDock />;

  return (
    <nav
      aria-label={t("nav.watch")}
      className="border-edge-1 bg-ink-900 flex w-[252px] shrink-0 flex-col border-r px-3"
    >
      {/* 品牌：提灯标记 + 字标（标记为原型原始 SVG，不自绘） */}
      <div className="flex flex-none items-center gap-2.5 px-2.5 pt-[21px] pb-[15px]">
        <Link to="/" className="flex min-w-0 items-center gap-2.5 rounded-md">
          <BrandMark size={31} />
          <span className="min-w-0">
            <span className="font-display text-bone block text-xl font-semibold tracking-[0.155em] leading-none">
              KUSTOS
            </span>
            <span className="text-faint mt-1 block text-2xs font-semibold tracking-[0.19em]">
              SELF-HOSTED
            </span>
          </span>
        </Link>
      </div>

      {/* 实例卡：只是标签，没有可切换的 workspace 实体 */}
      <div className="border-edge-1 bg-ink-750/55 mb-1 flex flex-none items-center gap-[9px] rounded-md border px-[9px] py-[7px]">
        <span
          aria-hidden="true"
          className="border-amber/35 bg-amber/10 grid size-[25px] shrink-0 place-items-center rounded-md border"
        >
          <BrandMark size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-bone-2 block truncate text-sm font-semibold leading-tight">
            {t("nav.instanceName")}
          </span>
          <span className="text-muted-2 block truncate font-mono text-2xs leading-snug">
            {window.location.host}
          </span>
        </span>
      </div>

      {/* 导航 */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {NAV_SECTIONS.map((section, index) => (
          <div key={section.label} className={cn(index > 0 && "mt-4 border-edge-1 border-t pt-[15px]")}>
            <NavGroup label={section.label}>
              {section.items.map((item) => (
                <NavItemRow key={item.id} item={item} to={navItemHref(item, base)} />
              ))}
            </NavGroup>
          </div>
        ))}

        {isAdmin ? (
          <div className="mt-4 border-edge-1 border-t pt-[15px]">
            <NavGroup label={INSTANCE_SECTION.label}>
              {INSTANCE_SECTION.items.map((item) => (
                <NavItemRow key={item.id} item={item} to={navItemHref(item, base)} />
              ))}
            </NavGroup>
          </div>
        ) : null}
      </div>

      {/* 底部账号行 */}
      <div className="border-edge-1 relative flex-none border-t px-1 pt-2.5 pb-[13px]">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="hover:bg-ink-750/50 flex w-full items-center gap-[9px] rounded-md px-[9px] py-[7px] text-left transition-colors"
            >
              <ToneAvatar initials={initialsOf(user?.full_name, user?.username ?? "?")} tone="amber" size="sm" />
              <span className="min-w-0 flex-1">
                <span className="text-bone-2 block truncate text-sm font-medium leading-tight">
                  {user?.full_name || user?.username || "—"}
                </span>
                <span className="text-muted-2 block text-2xs leading-tight">
                  {isAdmin ? t("nav.globalAdmin") : t("nav.member")}
                </span>
              </span>
              <MoreHorizontal className="text-muted-2 size-[15px]" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-[214px]">
            <DropdownMenuLabel className="text-xs">
              {user?.username} · @{user?.username}
            </DropdownMenuLabel>
            <DropdownMenuItem asChild>
              <Link to="/account">
                <UserRound className="text-muted-2 size-[14px]" aria-hidden="true" />
                {t("nav.profilePrefs")}
              </Link>
            </DropdownMenuItem>
            {isAdmin ? (
              <DropdownMenuItem asChild>
                <Link to="/admin">
                  <Shield className="text-muted-2 size-[14px]" aria-hidden="true" />
                  {t("nav.adminConsole")}
                </Link>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            {/* 语言：单击在 zh/en 间直接切换，右侧保留当前语言显示。
               只有两种受支持语言，二级单选菜单是多余的深度；桌面端左轨
               同样是单击切换（shell.tsx 的 LanguageToggle）。 */}
            <DropdownMenuItem
              onSelect={(event) => {
                // 阻止默认关闭菜单：切换语言后让用户继续停留，能立刻再点一次切回
                event.preventDefault();
                setLocale(nextLocale);
              }}
            >
              <Languages className="text-muted-2 size-[14px]" aria-hidden="true" />
              {t("common.language")}
              <span className="text-faint mr-0.5 ml-auto text-2xs">
                {LOCALE_LABELS[activeLocale]}
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                void logout().then(() => navigate("/login", { replace: true }));
              }}
            >
              <LogOut className="text-muted-2 size-[14px]" aria-hidden="true" />
              {t("nav.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}
