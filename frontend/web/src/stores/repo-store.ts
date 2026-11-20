import { create } from "zustand";

import { api } from "@/lib/api/client";
import { useAuthStore } from "@/stores/auth-store";

/** 仓库摘要（GET /api/v1/repositories 的列表项，按后端 Repository 模型取字段）。 */
export interface RepoSummary {
  id: string;
  name: string;
  path: string;
  description: string | null;
  is_public: boolean;
  owner_id: string;
  default_branch: string;
  fork_count: number;
  star_count: number;
  watch_count: number;
  updated_at: string;
}

/** 最近访问的仓库路径存在本地：顶栏切换器按它排序，跨刷新保留。 */
const RECENT_KEY = "kustos.recent-repositories";
/** 只留最近若干个，够切换器使用即可。 */
const RECENT_LIMIT = 20;

function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    // 隐私模式或存储被禁用：没有历史也能用，切换器会回落到列表顺序
    return [];
  }
}

interface RepoState {
  repos: RepoSummary[];
  /** 当前仓库；由 `RepoLayout` 按 URL 解析后写入，页面只读。 */
  current: RepoSummary | null;
  /** 最近访问过的仓库路径，最近的在前。 */
  recent: string[];
  loading: boolean;
  /** 列表是否已完成首次加载；重定向与深链接解析靠它判断「还不知道有没有仓库」。 */
  loaded: boolean;
  /** 拉取仓库列表；登录后由外壳触发。 */
  load: () => Promise<void>;
  /** 采用一个仓库对象（URL 解析结果 / 新建 / Fork），并补进列表。 */
  adopt: (repo: RepoSummary) => void;
  /** 记一次访问，供顶栏切换器排序。 */
  remember: (path: string) => void;
  /** 清空状态（退出登录、切换账号时调用，避免串账号数据）。 */
  reset: () => void;
}

/**
 * 仓库状态仓。
 *
 * 仓库级路由 `/:owner/:repo/*` 是当前仓库的唯一真相，`current` 只是它的
 * 缓存：`RepoLayout` 解析 URL 后 `adopt`，侧栏、命令面板与各功能页都从这里
 * 读当前仓库对象。列表用于侧栏渲染与 URL → 仓库的本地匹配。
 */
export const useRepoStore = create<RepoState>()((set, get) => ({
  repos: [],
  current: null,
  recent: readRecent(),
  loading: false,
  loaded: false,

  load: async () => {
    if (useAuthStore.getState().status !== "authed") return;
    set({ loading: true });
    try {
      const res = await api.GET("/api/v1/repositories", {
        // 后端 OpenAPI 未给该端点建 query 模型，分页参数先以断言传入
        params: { query: { page: 1, limit: 100 } } as never,
      });
      const items = (res.data as { items?: RepoSummary[] } | undefined)?.items ?? [];
      const { current, recent } = get();
      // 已解析的仓库优先（深链接可能来自列表首页之外）；没有则回到上次访问的，
      // 再没有才取列表第一个
      const remembered =
        recent.map((path) => items.find((item) => item.path === path)).find(Boolean) ?? null;
      set({
        repos: items,
        current: current ?? remembered ?? items[0] ?? null,
      });
    } finally {
      // 失败也要标记完成：重定向与骨架都靠它结束等待，错误由页面自己报
      set({ loading: false, loaded: true });
    }
  },

  adopt: (repo) =>
    set((state) => ({
      repos: state.repos.some((item) => item.id === repo.id) ? state.repos : [...state.repos, repo],
      current: repo,
    })),

  remember: (path) =>
    set((state) => {
      const next = [path, ...state.recent.filter((item) => item !== path)].slice(0, RECENT_LIMIT);
      try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        // 写不进去就只保留内存里的顺序
      }
      return { recent: next };
    }),

  reset: () => set({ repos: [], current: null, loading: false, loaded: false }),
}));
