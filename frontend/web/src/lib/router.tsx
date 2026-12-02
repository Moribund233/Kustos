import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate } from "react-router";

import { AppShell } from "@/components/layout/app-shell";
import { PageFallback } from "@/components/layout/page-fallback";
import { RepoLayout, RepoRedirect, RepoUnknownSegment } from "@/components/layout/repo-layout";
import { AnonOnly, RequireAuth } from "@/components/auth/require-auth";
import { OverviewPage } from "@/features/overview/pages/overview-page";
import { REPO_SEGMENTS, type RepoSegment } from "@/lib/repo-route";

/**
 * 页面级懒加载。
 *
 * 编辑器与 Markdown 渲染栈体积可观且只在对应页面用到，
 * 按路由切分可避免首屏为它们买单。
 */
const CodePage = lazy(() =>
  import("@/features/code/pages/code-page").then((m) => ({ default: m.CodePage })),
);
const RepoOverviewPage = lazy(() =>
  import("@/features/code/pages/repo-overview-page").then((m) => ({
    default: m.RepoOverviewPage,
  })),
);
const IssuesPage = lazy(() =>
  import("@/features/issue/pages/issues-page").then((m) => ({ default: m.IssuesPage })),
);
const PullPage = lazy(() =>
  import("@/features/pull-request/pages/pull-page").then((m) => ({ default: m.PullPage })),
);
const NewPullRequestPage = lazy(() =>
  import("@/features/pull-request/components/new-pull-request").then((m) => ({
    default: m.NewPullRequestPage,
  })),
);
const ReleasesPage = lazy(() =>
  import("@/features/release/pages/releases-page").then((m) => ({ default: m.ReleasesPage })),
);
const ReleaseDetailPage = lazy(() =>
  import("@/features/release/pages/release-detail-page").then((m) => ({
    default: m.ReleaseDetailPage,
  })),
);
const RepositorySettingsPage = lazy(() =>
  import("@/features/settings/pages/repository-settings-page").then((m) => ({
    default: m.RepositorySettingsPage,
  })),
);
const CommitsPage = lazy(() =>
  import("@/features/commits/pages/commits-page").then((m) => ({ default: m.CommitsPage })),
);
const ActionsPage = lazy(() =>
  import("@/features/actions/pages/actions-page").then((m) => ({ default: m.ActionsPage })),
);
const AccountPage = lazy(() =>
  import("@/features/account/pages/account-page").then((m) => ({ default: m.AccountPage })),
);
const AgentPage = lazy(() =>
  import("@/features/agent/pages/agent-page").then((m) => ({ default: m.AgentPage })),
);
const ChatPage = lazy(() =>
  import("@/features/chat/pages/chat-page").then((m) => ({ default: m.ChatPage })),
);
const AdminPage = lazy(() =>
  import("@/features/admin/pages/admin-page").then((m) => ({ default: m.AdminPage })),
);
const LoginPage = lazy(() =>
  import("@/features/auth/pages/login-page").then((m) => ({ default: m.LoginPage })),
);
const OAuthCallbackPage = lazy(() =>
  import("@/features/auth/pages/oauth-callback-page").then((m) => ({
    default: m.OAuthCallbackPage,
  })),
);
const ForgotPasswordPage = lazy(() =>
  import("@/features/auth/pages/email-flows-page").then((m) => ({
    default: m.ForgotPasswordPage,
  })),
);
const ResetPasswordPage = lazy(() =>
  import("@/features/auth/pages/email-flows-page").then((m) => ({
    default: m.ResetPasswordPage,
  })),
);
const VerifyEmailPage = lazy(() =>
  import("@/features/auth/pages/email-flows-page").then((m) => ({
    default: m.VerifyEmailPage,
  })),
);
const PreviewPage = lazy(() =>
  import("@/features/preview/pages/preview-page").then((m) => ({ default: m.PreviewPage })),
);

/** 懒加载页面统一包一层落点骨架。 */
function page(element: ReactNode) {
  return <Suspense fallback={<PageFallback />}>{element}</Suspense>;
}

/**
 * 旧扁平地址在无仓库时的落页面。
 *
 * 各仓库页都自带 `!repo` 空态，这里复用同一组件，用户停在原地址就能看到
 * 「暂无仓库」的提示；不需要另造一个统一空态，也不会跳到概览显得突兀。
 */
function flatPageFor(segment: RepoSegment): ReactNode {
  switch (segment) {
    case "overview":
      return <RepoOverviewPage />;
    case "code":
      return <CodePage />;
    case "commits":
      return <CommitsPage />;
    case "issues":
      return <IssuesPage />;
    case "pull-requests":
      return <PullPage />;
    case "actions":
      return <ActionsPage />;
    case "releases":
      return <ReleasesPage />;
    case "chat":
      return <ChatPage />;
    case "settings":
      return <RepositorySettingsPage />;
  }
}

/**
 * 路由表。nginx 用 `try_files $uri $uri/ /index.html` 兜底，因此直接用 history 模式。
 *
 * 两级组织：实例级页面（概览 `/`、Agent、账号、管理台）是单段路径；仓库级
 * 页面是 `/:owner/:repo/<子页>`，仓库身份写在地址里，刷新与分享都以 URL
 * 为准，由 `RepoLayout` 解析成仓库对象。旧扁平地址（`/code`、`/issues`…）
 * 保留重定向，书签与外部链接不至于 404。静态段优先于 `:owner/:repo`，
 * 实例级路径因此不会被当成仓库前缀。
 */
export const router = createBrowserRouter([
  {
    path: "/login",
    element: (
      <AnonOnly>
        <Suspense fallback={<PageFallback />}>
          <LoginPage />
        </Suspense>
      </AnonOnly>
    ),
  },
  {
    path: "/forgot-password",
    element: (
      <Suspense fallback={<PageFallback />}>
        <ForgotPasswordPage />
      </Suspense>
    ),
  },
  {
    path: "/reset-password",
    element: (
      <Suspense fallback={<PageFallback />}>
        <ResetPasswordPage />
      </Suspense>
    ),
  },
  {
    path: "/verify-email",
    element: (
      <Suspense fallback={<PageFallback />}>
        <VerifyEmailPage />
      </Suspense>
    ),
  },
  {
    path: "/auth/:provider/callback",
    element: (
      <Suspense fallback={<PageFallback />}>
        <OAuthCallbackPage />
      </Suspense>
    ),
  },
  {
    path: "/preview",
    element: (
      <Suspense fallback={<PageFallback />}>
        <PreviewPage />
      </Suspense>
    ),
  },
  {
    path: "/",
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      {
        index: true,
        element: <OverviewPage />,
      },
      {
        path: "agent",
        element: page(<AgentPage />),
      },
      {
        path: "account",
        element: page(<AccountPage />),
      },
      {
        path: "admin",
        element: page(<AdminPage />),
      },
      // 旧扁平地址：等仓库列表加载后重定向到当前仓库的同名子页；
      // 一个仓库都没有时原地渲染目标页空态，而非跳概览（无提示且突兀）。
      ...REPO_SEGMENTS.map((segment) => ({
        path: segment,
        element: <RepoRedirect segment={segment} fallback={page(flatPageFor(segment))} />,
      })),
      {
        path: ":owner/:repo",
        element: <RepoLayout />,
        children: [
          {
            index: true,
            element: <Navigate to="overview" replace />,
          },
          {
            path: "overview",
            element: page(<RepoOverviewPage />),
          },
          {
            path: "code",
            element: page(<CodePage />),
          },
          {
            path: "commits",
            element: page(<CommitsPage />),
          },
          {
            path: "actions",
            element: page(<ActionsPage />),
          },
          {
            path: "issues",
            element: page(<IssuesPage />),
          },
          {
            path: "pull-requests/new",
            element: page(<NewPullRequestPage />),
          },
          {
            path: "pull-requests",
            element: page(<PullPage />),
          },
          {
            path: "releases",
            element: page(<ReleasesPage />),
          },
          {
            path: "releases/:releaseNumber",
            element: page(<ReleaseDetailPage />),
          },
          {
            path: "settings",
            element: page(<RepositorySettingsPage />),
          },
          {
            path: "chat",
            element: page(<ChatPage />),
          },
          {
            path: "*",
            element: <RepoUnknownSegment />,
          },
        ],
      },
      {
        // 单段未知路径（/foo）不是仓库地址，回工作台
        path: "*",
        element: <Navigate to="/" replace />,
      },
    ],
  },
]);
