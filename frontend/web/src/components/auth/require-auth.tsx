import { useEffect, type ReactNode } from "react";
import { Navigate } from "react-router";

import { PageFallback } from "@/components/layout/page-fallback";
import { hasSeenPreview } from "@/features/preview/lib/preview-storage";
import { useAuthStore } from "@/stores/auth-store";
import { useRepoStore } from "@/stores/repo-store";

/**
 * 登录态守卫：包在需要会话的路由树外。
 *
 * boot 阶段渲染骨架等恢复结果；anon 先看是否做过首次引导：没看过就把
 * 访客送进 /preview（4 步概览末尾的「去登录」正是引导登录的入口），看过
 * 才踢回登录页；authed 放行并在首次进入时拉取仓库列表（侧栏与仓库级
 * 页面的数据源）。
 *
 * 之前浮层挂在 AppShell 上，导致匿名首访不弹、登录后反而弹的倒错。引导
 * 前移到这里后，预览只发生在匿名态，登录后不再有浮层。
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const restore = useAuthStore((state) => state.restore);
  const loadRepos = useRepoStore((state) => state.load);

  useEffect(() => {
    if (status === "boot") void restore();
  }, [status, restore]);

  useEffect(() => {
    if (status === "authed") void loadRepos();
  }, [status, loadRepos]);

  if (status === "boot") return <PageFallback />;
  if (status === "anon") {
    return <Navigate to={hasSeenPreview() ? "/login" : "/preview"} replace />;
  }
  return <>{children}</>;
}

/**
 * 游客守卫：已登录时登录页没有存在意义，直接回工作台。
 */
export function AnonOnly({ children }: { children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const restore = useAuthStore((state) => state.restore);

  useEffect(() => {
    if (status === "boot") void restore();
  }, [status, restore]);

  if (status === "authed") return <Navigate to="/" replace />;
  return <>{children}</>;
}
