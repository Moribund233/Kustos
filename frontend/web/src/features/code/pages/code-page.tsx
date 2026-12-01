import {
  Activity,
  BookOpen,
  Bot,
  Braces,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FolderOpen,
  GitBranch,
  GitFork,
  History,
  Link2,
  MoveRight,
  Pencil,
  Search,
  SearchCode,
  Send,
  Star,
  Tag,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import i18n from "@/lib/i18n";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";

import { CodeView } from "@/components/editor/code-view";
import { CollabEditor } from "@/components/editor/collab-editor";
import { DiffViewer, type DiffPayload } from "@/components/editor/diff-viewer";
import { Lamp, Chip, RailBlock, Stage, type DockTab } from "@/components/kit/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { type CodeFile, type SymbolNode } from "@/features/code/types";
import { FileBlameDialog } from "@/features/code/components/file-blame-dialog";
import { CodeSearchDialog } from "@/features/code/components/code-search-dialog";
import { FileEditDialog } from "@/features/code/components/file-edit-dialog";
import { FileHistoryDialog } from "@/features/code/components/file-history-dialog";
import { ForkDialog } from "@/features/code/components/fork-dialog";
import { RepoTabs } from "@/components/layout/repo-tabs";
import { SocialDialog } from "@/features/code/components/social-dialog";
import { SymbolLookupDialog } from "@/features/code/components/symbol-lookup-dialog";
import { api, getAccessToken } from "@/lib/api/client";
import { ApiError, toApiError } from "@kustos/api";
import {
  createCollabSession,
  saveCollabDocument,
  type CollabSession,
  type CollabStatus,
} from "@/lib/collab/client";
import { formatRelative } from "@/lib/datetime/format";
import { useApiQuery } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth-store";
import { useRepoStore } from "@/stores/repo-store";

interface CodePageProps {
  /** 当前查看的文件路径；覆盖 searchParams 的 ?path=。 */
  path?: string;
  /** 文件内容；传入时跳过 blob 请求直接渲染。 */
  content?: string;
  /** 当前提交的差异；存在时以 diff 视图展示。 */
  diff?: DiffPayload;
}

/* ------------------------------------------------------------------ */
/* 后端视图类型（repository_browser_controller 返回体均为 unknown，     */
/* 按控制器/服务层实际字段断言）                                        */
/* ------------------------------------------------------------------ */

/** GET /branches 的列表项（Branch 模型，只取用到的字段）。 */
interface BranchInfo {
  name: string;
  is_default?: boolean;
}

/** GET /tree 的单层条目；接口不递归，子目录展开时再按层拉取。 */
interface TreeEntry {
  name: string;
  type: "tree" | "blob";
  path: string;
  size?: number;
}

interface TreeResponse {
  entries: TreeEntry[];
  is_empty?: boolean;
  /** 递归模式下后端是否因条目过多被截断。 */
  truncated?: boolean;
}

/** GET /blob 的返回体。 */
interface BlobInfo {
  content: string;
  size: number;
  is_binary: boolean;
  language: string | null;
  /** 空仓库（无提交）时为 true。 */
  is_empty?: boolean;
}

/** GET /symbols 的返回体（符号为平铺列表）。 */
interface SymbolsResponse {
  symbols: { name: string; type: string; line: number }[];
}

/** GET /commits 的列表项。 */
interface CommitInfo {
  sha: string;
  message: string;
  author: { name: string; date: string };
}

interface CommitsResponse {
  commits?: CommitInfo[];
}

/** 超过该大小不进 CodeView，提示「文件过大」（blob 接口始终返回全文，这里做浏览器侧兜底）。 */
const MAX_VIEW_BYTES = 1024 * 1024;

/** 协作连接状态文案；未连接时为 connecting。 */
const COLLAB_STATUS_LABEL: Record<CollabStatus, string> = {
  connecting: "code.collabConnecting",
  connected: "code.collabConnected",
  disconnected: "code.collabDisconnected",
  error: "code.collabError",
};

/**
 * 非 2xx 响应包装成 `ApiError`。
 *
 * 旧写法把整个错误信封 `JSON.stringify` 后塞进 Error.message，界面就会直接显示
 * 一坨 `{"detail":"文件不存在","error":{...}}`；现在只保留后端已翻译的 detail，
 * 机器可读码另存在 `code` 上供界面区分「文件不存在」与「服务端故障」。
 */
function fail(res: { error?: unknown; response: Response }, fallback: string): never {
  throw toApiError(res.error, res.response.status, fallback);
}

async function fetchTree(repoId: string, ref: string, path: string): Promise<TreeResponse> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/tree", {
    params: { path: { repo_id: repoId }, query: { ref, path } },
  });
  if (!res.data) fail(res, i18n.t("code.treeLoadFailed"));
  return res.data as TreeResponse;
}

/**
 * 拉取整棵子树并摊平成文件全路径。
 *
 * 单层 /tree 只能按目录名过滤，输入 `app` 时根目录没有任何名字含 app，
 * 于是列表全空；过滤要么逐层爬（请求数不可控），要么一次拿全量清单。
 * 这里走 `recursive=true`，由后端一次摊平。
 */
async function fetchTreeRecursive(repoId: string, ref: string): Promise<TreeResponse> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/tree", {
    params: { path: { repo_id: repoId }, query: { ref, recursive: true } },
  });
  if (!res.data) fail(res, i18n.t("code.treeLoadFailed"));
  return res.data as TreeResponse;
}

/** 后端符号 type → 页面 SymbolNode kind。 */
function toSymbolNode(symbol: { name: string; type: string; line: number }): SymbolNode {
  const kind = symbol.type === "class" ? "class" : symbol.type === "function" ? "fn" : "const";
  return { kind, name: symbol.name, line: symbol.line };
}

/** 字节数转人类可读大小。 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let index = -1;
  do {
    value /= 1024;
    index += 1;
  } while (value >= 1024 && index < units.length - 1);
  return `${value.toFixed(1)} ${units[index]}`;
}

function panelDock(): DockTab[] {
  const kicker = i18n.t("code.kickerThisFile");
  return [
    {
      id: "symbols",
      icon: BookOpen,
      label: i18n.t("code.dockSymbols"),
      kicker,
      ariaLabel: i18n.t("code.dockSymbolsAria"),
    },
    {
      id: "facts",
      icon: Activity,
      label: i18n.t("code.dockFacts"),
      kicker,
      ariaLabel: i18n.t("code.dockFactsAria"),
    },
    {
      id: "agent",
      icon: Bot,
      label: i18n.t("code.dockAgent"),
      kicker,
      ariaLabel: i18n.t("code.dockAgentAria"),
    },
  ];
}

const QUIET_BTN =
  "text-muted hover:text-bone-2 inline-flex h-[26px] items-center gap-1 rounded px-[7px] text-2xs transition-colors hover:bg-ink-800/60";

/**
 * 代码浏览页。
 *
 * 画布是页面本体（文件树 + 代码视图）；符号大纲、文件事实与 Agent
 * 提问浮在画布右缘的 Stage 面板里。数据来自 repository_browser_controller
 * （分支/文件树/blob/符号/提交），当前仓库取自 repo-store；文件选中
 * 状态由 ?path= 驱动，刷新可保留。传入 path/content/diff 时以传入内容覆盖。
 */
export function CodePage({ path, content, diff }: CodePageProps) {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const [searchParams, setSearchParams] = useSearchParams();

  const [branchOverride, setBranchOverride] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [codeSearchOpen, setCodeSearchOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [blameOpen, setBlameOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [social, setSocial] = useState<"star" | "watch" | null>(null);
  const [lookupName, setLookupName] = useState<string | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);

  // 协作编辑会话：为空表示处于只读浏览，非空表示当前文件已接入 CRDT
  const user = useAuthStore((state) => state.user);
  const [collab, setCollab] = useState<CollabSession | null>(null);
  const [collabStatus, setCollabStatus] = useState<CollabStatus | null>(null);
  const [collabPeers, setCollabPeers] = useState(1);
  const [collabMembers, setCollabMembers] = useState<
    { clientID: number; name: string; color: string }[]
  >([]);
  const [collabCanWrite, setCollabCanWrite] = useState(false);
  const collabRef = useRef<CollabSession | null>(null);
  collabRef.current = collab;

  const repoId = repo?.id ?? "";
  const branch = branchOverride ?? repo?.default_branch ?? "";
  const selectedPath = path ?? searchParams.get("path") ?? "";

  // 切仓库/分支后旧展开路径可能不存在，清空避免残留报错
  useEffect(() => {
    setExpanded(new Set());
  }, [repoId, branch]);

  // 切仓库后旧分支名可能不存在，回落到新仓库默认分支
  useEffect(() => {
    setBranchOverride(null);
  }, [repoId]);

  // 选中文件的祖先目录自动展开，刷新后文件树能揭示 ?path=
  useEffect(() => {
    if (!selectedPath) return;
    const parts = selectedPath.split("/");
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let index = 1; index < parts.length; index += 1) {
        next.add(parts.slice(0, index).join("/"));
      }
      return next;
    });
  }, [selectedPath, setExpanded]);

  // 切文件/分支/仓库即结束会话：Y.Doc 绑定的是单个文档，复用会把内容写错文件
  useEffect(() => {
    collabRef.current?.destroy();
    setCollab(null);
    setCollabStatus(null);
    setCollabPeers(1);
  }, [repoId, branch, selectedPath]);

  /**
   * 进入协作编辑。
   *
   * 网关按 docKey（`repo:branch:path`）向 app 校验读写权限，因此这里只需要令牌与
   * 文档键；写权限只在本地决定编辑器是否可输入，最终由 `/collab/save` 裁决。
   */
  const openCollab = async (options?: { inviteToken?: string; scope?: string }) => {
    if (!repo || !selectedPath) return;
    const token = getAccessToken();
    if (!token) {
      toast.error(t("code.sessionExpired"));
      return;
    }

    if (options?.inviteToken) {
      // 邀请链接进来说明对方可能没有仓库成员身份，写权限直接取邀请档位
      setCollabCanWrite(options.scope === "write");
    } else {
      try {
        const res = await api.GET("/api/v1/repositories/{repo_id}/members", {
          params: { path: { repo_id: repoId } },
        });
        const members = (Array.isArray(res.data) ? res.data : []) as {
          user?: { id?: string } | null;
          role?: string;
        }[];
        const me = members.find((member) => member.user?.id === user?.id);
        // 仓库 owner 不一定在成员表里（owner 记在 repository.owner_id），
        // 所以除了成员角色，还要认「自己是 owner」与全局管理员
        const writableByRole =
          me?.role === "owner" || me?.role === "admin" || me?.role === "developer";
        const writableByOwner = repo.owner_id === user?.id;
        const isAdmin = user?.is_admin === true;
        // 非成员（例如公开仓的陌生访客）默认只读，除非是管理员或 owner
        setCollabCanWrite(writableByRole || writableByOwner || isAdmin);
      } catch {
        setCollabCanWrite(false);
      }
    }

    const session = createCollabSession({
      documentName: `${repo.id}:${branch}:${selectedPath}`,
      accessToken: token,
      username: user?.username,
      inviteToken: options?.inviteToken,
      onStatus: setCollabStatus,
    });

    session.provider.awareness?.on("change", () => {
      const awareness = session.provider.awareness;
      if (!awareness) return;
      const members = Array.from(awareness.getStates().entries()).flatMap(([clientID, state]) => {
        const tag = (state as { user?: { name?: string; color?: string } }).user;
        return tag?.name
          ? [{ clientID, name: tag.name, color: tag.color ?? "#30bced" }]
          : [];
      });
      setCollabPeers(members.length);
      setCollabMembers(members);
    });

    setCollab(session);
  };

  /** 退出协作并回到只读视图；顺带刷新 blob，显示别人刚保存的内容。 */
  const closeCollab = () => {
    collabRef.current?.destroy();
    setCollab(null);
    setCollabStatus(null);
    setCollabMembers([]);
    setCollabPeers(1);
    void blobQuery.refetch();
  };

  /** 请求网关把当前 CRDT 内容存成一次草稿提交（落草稿分支，不碰工作分支）。 */
  const saveCollab = () => {
    if (!collab) return;
    void saveCollabDocument(collab.provider, t("code.draftCommitMessage", { path: selectedPath }));
    toast.success(t("code.draftSaved"));
  };

  const [publishBusy, setPublishBusy] = useState(false);

  /** 把草稿分支的全部变更 squash 成工作分支上的一次提交。 */
  const publishDraft = async () => {
    if (!repo || publishBusy) return;
    setPublishBusy(true);
    try {
      const res = await api.POST("/api/v1/repositories/{repo_id}/collab/publish", {
        params: { path: { repo_id: repoId } },
        body: { branch, message: t("code.publishCommitMessage", { path: selectedPath }) },
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("code.publishFailed"));
      }
      const data = res.data as { commit_id: string | null; paths: string[] };
      if (!data.commit_id) {
        toast.info(t("code.noDraftChanges"));
        return;
      }
      toast.success(t("code.publishedFiles", { count: data.paths.length }));
      void blobQuery.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("code.publishFailed"));
    } finally {
      setPublishBusy(false);
    }
  };

  // 邀请链接落地：带 ?invite= 打开时自动接入协作，不必再点一次
  const openCollabRef = useRef(openCollab);
  openCollabRef.current = openCollab;
  const autoInviteRef = useRef<string | null>(null);
  useEffect(() => {
    const token = searchParams.get("invite");
    if (!token || !repo || !selectedPath) return;
    if (autoInviteRef.current === token || collabRef.current) return;
    autoInviteRef.current = token;
    void openCollabRef.current({
      inviteToken: token,
      scope: searchParams.get("invite_scope") ?? "read",
    });
  }, [searchParams, repo, selectedPath]);

  // 邀请签发：后端返回 token，链接指回本页并带上文档路径
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteScope, setInviteScope] = useState<"read" | "write">("write");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteLink, setInviteLink] = useState("");

  const issueInvite = async () => {
    if (!repo || !selectedPath) return;
    setInviteBusy(true);
    try {
      const res = await api.POST("/api/v1/repositories/{repo_id}/collab/invites", {
        params: { path: { repo_id: repoId } },
        body: {
          doc_key: `${repo.id}:${branch}:${selectedPath}`,
          scope: inviteScope,
          ttl_minutes: 60,
        },
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("code.inviteIssueFailed"));
      }
      const data = res.data as { token: string; scope: string };
      const link = `${window.location.origin}/code?path=${encodeURIComponent(selectedPath)}&invite=${encodeURIComponent(data.token)}&invite_scope=${data.scope}`;
      setInviteLink(link);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("code.inviteIssueFailed"));
    } finally {
      setInviteBusy(false);
    }
  };

  const branchesQuery = useApiQuery<BranchInfo[]>({
    queryKey: ["code", repoId, "branches"],
    enabled: !!repo,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/branches", {
        params: { path: { repo_id: repoId } },
      });
      if (!res.data) fail(res, i18n.t("code.branchLoadFailed"));
      return res.data as BranchInfo[];
    },
  });

  const treeQuery = useApiQuery<TreeResponse>({
    queryKey: ["code", repoId, "tree", branch, ""],
    enabled: !!repo,
    queryFn: () => fetchTree(repoId, branch, ""),
  });

  // 过滤词非空时才拉全量清单：单层 /tree 无法匹配深层路径（输入 app 时根目录一条都不含）
  const filterQuery = useApiQuery<TreeResponse>({
    queryKey: ["code", repoId, "tree", branch, "__recursive__"],
    enabled: !!repo && filter.trim().length > 0,
    staleTime: 60_000,
    queryFn: () => fetchTreeRecursive(repoId, branch),
  });

  const blobQuery = useApiQuery<BlobInfo>({
    queryKey: ["code", repoId, "blob", branch, selectedPath],
    enabled: !!repo && !!selectedPath && content === undefined,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/blob", {
        params: { path: { repo_id: repoId }, query: { path: selectedPath, ref: branch } },
      });
      if (!res.data) fail(res, i18n.t("code.blobLoadFailed"));
      return res.data as BlobInfo;
    },
  });

  const symbolsQuery = useApiQuery<SymbolsResponse>({
    queryKey: ["code", repoId, "symbols", branch, selectedPath],
    enabled: !!repo && !!selectedPath,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/symbols", {
        params: { path: { repo_id: repoId }, query: { path: selectedPath, ref: branch } },
      });
      if (!res.data) fail(res, i18n.t("code.symbolsLoadFailed"));
      return res.data as SymbolsResponse;
    },
  });

  // 文件的最近提交（commits?path= 只在第一页取第一条）
  const lastCommitQuery = useApiQuery<CommitInfo | null>({
    queryKey: ["code", repoId, "commits", branch, selectedPath],
    enabled: !!repo && !!selectedPath,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/commits", {
        params: { path: { repo_id: repoId }, query: { ref: branch, path: selectedPath, page: 1, per_page: 1 } },
      });
      const payload = res.data as CommitsResponse | undefined;
      return payload?.commits?.[0] ?? null;
    },
  });

  const blob = blobQuery.data;
  /** blob 失败时区分「文件不存在」与一般错误：前者给可操作提示，不把错误信封糊到界面上。 */
  const blobMissing = blobQuery.error instanceof ApiError && blobQuery.error.code === "file_not_found";
  // 符号大纲/引用跳转的目标行；?line= 支持从搜索结果直接定位
  const lineParam = Number(searchParams.get("line")) || null;
  const [revealLine, setRevealLine] = useState<number | null>(null);
  useEffect(() => {
    setRevealLine(lineParam);
  }, [selectedPath, lineParam]);

  const file: CodeFile = {
    path: selectedPath,
    lang: blob?.language ?? "",
    size: blob ? formatBytes(blob.size) : "",
    content: content ?? blob?.content ?? "",
    symbols: (symbolsQuery.data?.symbols ?? []).map(toSymbolNode),
    diff,
  };
  const showDiff = diff !== undefined;
  const lineCount = useMemo(() => file.content.split("\n").length, [file.content]);

  /** 仓库没有提交（空仓库）：blob 与根树都会带 is_empty。 */
  const isEmptyRepo = (blob?.is_empty ?? false) || (treeQuery.data?.is_empty ?? false);

  if (!repo) {
    return (
      <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
        <div className="border-edge-2 flex flex-col items-center gap-2 rounded-[10px] border py-24">
          <p className="text-bone-2 text-base font-medium">{t("code.noRepoYet")}</p>
          <p className="text-muted-2 max-w-[42ch] text-center text-xs leading-relaxed">
            {t("code.emptyHint")}
          </p>
        </div>
      </div>
    );
  }

  const owner = repo.path.split("/")[0] ?? repo.path;
  const branchNames = branchesQuery.data?.map((item) => item.name) ?? [];
  if (branch && !branchNames.includes(branch)) branchNames.push(branch);
  // SSH clone 地址：git@<当前实例主机>:<owner>/<repo>.git
  const cloneUrl = `git@${window.location.host}:${repo.path}.git`;
  const lastCommit = lastCommitQuery.data ?? null;

  const toggleFolder = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const selectFile = (nextPath: string) => {
    setSearchParams({ path: nextPath });
  };

  const refreshFile = () => {
    void blobQuery.refetch();
    void treeQuery.refetch();
    void lastCommitQuery.refetch();
  };

  const deleteFile = async () => {
    if (!selectedPath || !window.confirm(t("code.deleteFileConfirm", { path: selectedPath }))) return;
    const res = await api.DELETE("/api/v1/repositories/{repo_id}/contents/{file_path}", {
      params: { path: { repo_id: repoId, file_path: selectedPath }, query: { branch } },
    });
    if (res.error) {
      toast.error((res.error as { detail?: string }).detail ?? t("code.deleteFileFailed"));
      return;
    }
    toast.success(t("code.fileDeleted"));
    setSearchParams({});
    refreshFile();
  };

  const moveFile = async () => {
    if (!selectedPath || !moveTo.trim()) return;
    const res = await api.POST("/api/v1/repositories/{repo_id}/contents/move", {
      params: { path: { repo_id: repoId } },
      body: { from_path: selectedPath, to_path: moveTo.trim(), branch } as never,
    });
    if (res.error) {
      toast.error((res.error as { detail?: string }).detail ?? t("code.moveFailed"));
      return;
    }
    toast.success(t("code.fileMoved"));
    setMoveOpen(false);
    selectFile(moveTo.trim());
    refreshFile();
  };

  const filterTerm = filter.trim().toLowerCase();

  return (
    <>
    <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      {/* 仓库页头 */}
      <header className="border-edge-1 flex items-end justify-between gap-7 border-b pb-5">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
            {owner} <span className="px-0.5">/</span> {repo.name}
          </p>
          <div className="mt-[7px] flex items-center gap-2.5">
            <h1 className="font-display text-bone text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
              {repo.name}
            </h1>
            <span className="border-edge-2 text-muted inline-flex h-[19px] items-center rounded-full border px-[7px] text-2xs font-medium">
              {repo.is_public ? "Public" : "Private"}
            </span>
          </div>
          {repo.description ? <p className="text-muted mt-[9px] text-base">{repo.description}</p> : null}
          <p className="text-muted-2 mt-[7px] flex flex-wrap items-center gap-1.5 text-xs">
            <span>
              {t("code.defaultBranchLabel")} <span className="font-mono">{repo.default_branch}</span>
            </span>
          </p>
        </div>
        <div className="flex flex-none items-center gap-[5px] pb-[3px]">
          <RepoStat icon={Star} value={repo.star_count} label="Stars" onClick={() => setSocial("star")} />
          <RepoStat icon={GitFork} value={repo.fork_count} label="Forks" onClick={() => setForkOpen(true)} />
          <RepoStat icon={Eye} value={repo.watch_count} label="Watch" onClick={() => setSocial("watch")} />
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(cloneUrl);
              toast.info(t("code.cloneCopied"));
            }}
            className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 ml-1 inline-flex h-[27px] items-center gap-[7px] rounded-md border px-2.5 text-xs font-medium transition-colors"
          >
            <Copy className="size-3" aria-hidden="true" />
            Clone
          </button>
        </div>
      </header>

      <RepoTabs />

      {/* 工具条：分支 / 路径 / 查找 */}
      <div className="border-edge-1 flex items-center gap-2.5 border-b py-[11px]">
        <div className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={branchOpen}
            onClick={() => setBranchOpen((open) => !open)}
            className="border-edge-2 bg-ink-900/70 hover:border-edge-3 hover:bg-ink-800 text-bone-2 inline-flex h-[30px] items-center gap-[7px] rounded-md border px-2.5 font-mono text-xs transition-colors"
          >
            <GitBranch className="size-[13px] text-amber" aria-hidden="true" />
            {branch}
            <ChevronDown className="text-muted-2 size-3" aria-hidden="true" />
          </button>
          {branchOpen ? (
            <>
              <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setBranchOpen(false)} />
              <div role="menu" className="border-edge-2 bg-ink-850 absolute top-[calc(100%+7px)] left-0 z-50 w-[238px] rounded-[10px] border p-[5px] shadow-[0_20px_50px_rgba(0,0,0,0.5)]">
                <p className="text-muted-2 px-2 pt-1.5 pb-1 text-2xs font-semibold tracking-[0.13em] uppercase">{t("code.branches")}</p>
                {branchesQuery.isPending ? (
                  <div aria-hidden="true" className="flex flex-col gap-1.5 px-2 py-1.5">
                    {[0, 1, 2].map((index) => (
                      <Skeleton key={index} className="h-2.5" style={{ width: `${52 + index * 12}%` }} />
                    ))}
                  </div>
                ) : branchesQuery.error ? (
                  <button
                    type="button"
                    onClick={() => void branchesQuery.refetch()}
                    className="text-muted-2 hover:text-amber-2 w-full rounded-[5px] px-[9px] py-[7px] text-left text-xs transition-colors hover:underline"
                  >
                    {t("code.tapToRetry")}
                  </button>
                ) : branchNames.length === 0 ? (
                  <p className="text-muted-2 px-2 py-1.5 text-xs">{t("code.noBranches")}</p>
                ) : (
                  branchNames.map((name) => (
                    <button
                      key={name}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBranchOverride(name);
                        setBranchOpen(false);
                        toast.info(t("code.viewingBranch", { name }));
                      }}
                      className={cn(
                        "flex w-full items-center gap-[9px] rounded-[5px] px-[9px] py-[7px] text-left text-xs transition-colors",
                        name === branch ? "bg-ink-800/70 text-bone" : "text-bone-2 hover:bg-ink-800/70 hover:text-bone",
                      )}
                    >
                      <span className="truncate font-mono text-xs">{name}</span>
                      {name === repo.default_branch ? <span className="text-faint ml-auto font-mono text-2xs">{t("code.defaultChip")}</span> : null}
                    </button>
                  ))
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="text-muted-2 flex min-w-0 items-center gap-1 overflow-hidden font-mono text-xs whitespace-nowrap" aria-label={t("code.filePathAria")}>
          {(selectedPath || repo.path).split("/").map((part, index, parts) => (
            <span key={index} className={cn(index === parts.length - 1 && "text-bone-2")}>
              {index > 0 ? <span className="text-faint px-0.5">/</span> : null}
              {part}
            </span>
          ))}
        </div>

        <button
          type="button"
          aria-label={t("code.searchInRepoAria")}
          title={t("code.searchInRepo")}
          onClick={() => setCodeSearchOpen(true)}
          className="text-muted hover:text-bone-2 ml-auto inline-flex h-[27px] items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-ink-800/60"
        >
          <SearchCode className="size-3" aria-hidden="true" />
          {t("code.searchInRepo")}
        </button>
        <button
          type="button"
          aria-label={t("code.copyPath")}
          onClick={() => {
            void navigator.clipboard?.writeText(selectedPath);
            toast.info(t("code.pathCopied"));
          }}
          className="text-muted-2 hover:text-bone grid size-[30px] place-items-center rounded-md transition-colors hover:bg-ink-800"
        >
          <Copy className="size-[13px]" aria-hidden="true" />
        </button>
      </div>

      <Stage
        dock={panelDock()}
        panel={(tab) => (
          <CodePanel
            tab={tab}
            file={file}
            lastCommit={lastCommit}
            lastCommitLoading={lastCommitQuery.isPending}
            symbolsQuery={symbolsQuery}
            onJumpToLine={setRevealLine}
            onLookup={setLookupName}
          />
        )}
        className="mt-4"
      >
      {/* 画布：文件树 + 代码视图 */}
      <div className="border-edge-2 bg-ink-900/70 mt-4 grid h-[calc(100vh-368px)] min-h-[560px] grid-cols-[232px_minmax(0,1fr)] overflow-hidden rounded-[10px] border">
        <aside className="border-edge-1 bg-[rgba(10,18,22,0.6)] flex min-h-0 flex-col overflow-auto border-r" aria-label={t("code.fileTree")}>
          <div className="border-edge-1 bg-ink-900 sticky top-0 z-[2] border-b p-[9px]">
            <div className="border-edge-2 bg-ink-950/60 focus-within:border-amber/40 flex h-[29px] items-center gap-1.5 rounded-md border px-2 transition-colors">
              <Search className="text-muted-2 size-[13px]" aria-hidden="true" />
              <input
                ref={filterRef}
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={t("code.filterFilesPlaceholder")}
                aria-label={t("code.filterFilesAria")}
                autoComplete="off"
                className="text-bone min-w-0 flex-1 bg-transparent text-xs focus-visible:outline-none placeholder:text-muted-2"
              />
            </div>
          </div>
          <div className="flex-1 px-[5px] pt-[7px] pb-3">
            {filterTerm ? (
              <FileFilterResults
                query={filterQuery}
                term={filterTerm}
                currentPath={selectedPath}
                onSelect={selectFile}
              />
            ) : treeQuery.isPending ? (
              <FileTreeSkeleton />
            ) : treeQuery.error || !treeQuery.data ? (
              <button
                type="button"
                onClick={() => void treeQuery.refetch()}
                className="text-muted-2 hover:text-amber-2 w-full rounded px-[7px] py-1 text-left text-xs transition-colors hover:underline"
              >
                {t("code.tapToRetry")}
              </button>
            ) : isEmptyRepo ? (
              <p className="text-muted-2 px-[7px] py-1 text-xs">{t("code.noCommitsYet")}</p>
            ) : (
              <FileTreeRows
                entries={treeQuery.data.entries}
                repoId={repoId}
                branch={branch}
                expanded={expanded}
                currentPath={selectedPath}
                onToggleFolder={toggleFolder}
                onSelect={selectFile}
              />
            )}
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="border-edge-1 bg-ink-850/50 flex flex-none flex-wrap items-center justify-between gap-2 border-b px-[13px] py-2.5">
            <div className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="text-bone-2 truncate font-mono text-sm">{selectedPath || repo.path}</span>
              <span className="text-muted-2 text-xs">
                {showDiff && file.diff
                  ? t("code.diffStatLine", {
                        add: file.diff.stats.additions,
                        del: file.diff.stats.deletions,
                        files: file.diff.stats.files_changed,
                      })
                  : selectedPath
                    ? t("code.lineCountLang", { lines: lineCount, lang: file.lang || t("code.plainText") })
                    : t("code.selectFileHint")}
              </span>
            </div>
            <div className="flex flex-none items-center gap-px">
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => setEditOpen(true)}
                disabled={!selectedPath || !blob || blob.is_binary || Boolean(collab)}
              >
                <Pencil className="size-3" aria-hidden="true" />
                {t("code.edit")}
              </button>
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => {
                  setMoveTo(selectedPath);
                  setMoveOpen(true);
                }}
                disabled={!selectedPath || Boolean(collab)}
              >
                <MoveRight className="size-3" aria-hidden="true" />
                {t("code.move")}
              </button>
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => void deleteFile()}
                disabled={!selectedPath || Boolean(collab)}
              >
                <Trash2 className="size-3" aria-hidden="true" />
                {t("code.deleteFile")}
              </button>
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => setHistoryOpen(true)}
                disabled={!selectedPath}
              >
                <History className="size-3" aria-hidden="true" />
                {t("code.history")}
              </button>
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => setBlameOpen(true)}
                disabled={!selectedPath}
              >
                <Eye className="size-3" aria-hidden="true" />
                {t("code.blame")}
              </button>
              <button
                type="button"
                className={cn(QUIET_BTN, collab && "text-amber")}
                onClick={() => (collab ? closeCollab() : void openCollab())}
                disabled={!selectedPath || Boolean(blob?.is_binary)}
              >
                <Pencil className="size-3" aria-hidden="true" />
                {collab ? t("code.exitCollab") : t("code.startCollab")}
              </button>
              <button
                type="button"
                className={QUIET_BTN}
                onClick={() => {
                  void navigator.clipboard?.writeText(file.content);
                  toast.info(t("code.rawCopied"));
                }}
              >
                <Download className="size-3" aria-hidden="true" />
                {t("code.raw")}
              </button>
            </div>
          </div>

          {collab ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="border-edge-1 bg-ink-950/60 flex flex-none items-center gap-2 border-b px-3 py-1.5">
                <Lamp
                  tone={
                    collabStatus === "connected" ? "good" : collabStatus === "error" ? "bad" : "warn"
                  }
                  live={collabStatus !== "error"}
                />
                <span className="text-muted-2 font-mono text-2xs">
                  {t(COLLAB_STATUS_LABEL[collabStatus ?? "connecting"])}
                </span>
                <span className="text-faint font-mono text-2xs">{t("code.peersOnline", { count: collabPeers })}</span>
                {collabMembers.length > 0 ? (
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {collabMembers.map((member) => (
                      <span
                        key={member.clientID}
                        className="border-edge-2 bg-ink-750/50 text-bone-2 inline-flex h-[18px] items-center gap-1 rounded-full border px-1.5 font-mono text-2xs leading-none"
                      >
                        <span
                          className="size-[6px] flex-none rounded-full"
                          style={{ backgroundColor: member.color }}
                        />
                        {member.name}
                      </span>
                    ))}
                  </span>
                ) : null}
                {!collabCanWrite ? (
                  <span className="text-amber-2 font-mono text-2xs">{t("code.readOnlySuffix")}</span>
                ) : null}
                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setInviteOpen(true)}
                    disabled={!collabCanWrite}
                    className="text-muted-2 hover:text-bone inline-flex h-[24px] items-center px-1.5 font-mono text-2xs transition-colors disabled:opacity-40"
                  >
                    {t("code.inviteAction")}
                  </button>
                  <button
                    type="button"
                    onClick={publishDraft}
                    disabled={!collabCanWrite || collabStatus !== "connected" || publishBusy}
                    className="border-edge-2 text-bone-2 hover:border-edge-3 inline-flex h-[24px] items-center rounded-md border px-2 font-mono text-2xs transition-colors disabled:opacity-50"
                  >
                    {t("code.publishDraft")}
                  </button>
                  <button
                    type="button"
                    onClick={saveCollab}
                    disabled={!collabCanWrite || collabStatus !== "connected"}
                    className="border-edge-2 text-bone-2 hover:border-edge-3 inline-flex h-[24px] items-center rounded-md border px-2 font-mono text-2xs transition-colors disabled:opacity-50"
                  >
                    {t("code.saveDraft")}
                  </button>
                  <button
                    type="button"
                    onClick={closeCollab}
                    className="text-muted-2 hover:text-bone inline-flex h-[24px] items-center px-1.5 font-mono text-2xs transition-colors"
                  >
                    {t("code.endCollab")}
                  </button>
                </div>
              </div>
              <CollabEditor
                doc={collab.doc}
                provider={collab.provider}
                readOnly={!collabCanWrite}
                className="min-h-0 flex-1"
              />
            </div>
          ) : showDiff && file.diff ? (
            <div className="bg-ink-950 min-h-0 flex-1 overflow-auto p-3">
              <DiffViewer payload={file.diff} />
            </div>
          ) : !selectedPath ? (
            <p className="text-muted-2 grid min-h-0 flex-1 place-items-center text-sm">{t("code.selectFileHint")}</p>
          ) : blobQuery.isPending ? (
            <BlobSkeleton />
          ) : blobQuery.error || !blob ? (
            <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-muted text-sm">
                {blobMissing
                  ? t("code.blobMissing", { path: selectedPath })
                  : t("code.blobFailedMsg", { error: blobQuery.error?.message ?? "" })}
              </p>
              {blobMissing ? (
                <p className="text-muted-2 max-w-[46ch] text-xs leading-relaxed">{t("code.blobMissingHint")}</p>
              ) : null}
              <button
                type="button"
                onClick={() => void blobQuery.refetch()}
                className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 inline-flex h-[27px] items-center rounded-md border px-2.5 text-xs font-medium transition-colors"
              >
                {t("common.retry")}
              </button>
            </div>
          ) : isEmptyRepo ? (
            <p className="text-muted-2 grid min-h-0 flex-1 place-items-center text-sm">{t("code.noCommitsYet")}</p>
          ) : blob.is_binary ? (
            <p className="text-muted-2 grid min-h-0 flex-1 place-items-center text-sm">{t("code.binaryFile")}</p>
          ) : blob.size > MAX_VIEW_BYTES ? (
            <p className="text-muted-2 grid min-h-0 flex-1 place-items-center text-sm">{t("code.tooLarge")}</p>
          ) : (
            <CodeView
              content={file.content}
              path={file.path}
              className="min-h-0 flex-1"
              revealLine={revealLine ?? undefined}
            />
          )}

          <div className="border-edge-1 text-faint flex flex-none items-center gap-3.5 border-t px-3 py-2 font-mono text-2xs tracking-[0.02em]">
            <span>UTF-8</span>
            <span>LF</span>
            <span>{file.lang}</span>
            <span className="ml-auto">{file.size}</span>
          </div>
        </div>
      </div>
    </Stage>
    </div>

    <Dialog
      open={inviteOpen}
      onOpenChange={(open) => {
        setInviteOpen(open);
        if (!open) setInviteLink("");
      }}
    >
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("code.inviteTitle")}</DialogTitle>
          <DialogDescription>
            {t("code.inviteHint")}
          </DialogDescription>
        </DialogHeader>

        {inviteLink ? (
          <div className="flex flex-col gap-2">
            <input
              readOnly
              value={inviteLink}
              aria-label={t("code.inviteLinkAria")}
              onFocus={(event) => event.currentTarget.select()}
              className="border-edge-2 bg-ink-950/60 text-bone-2 w-full rounded-md border px-2.5 py-2 font-mono text-xs focus-visible:outline-none"
            />
            <p className="text-faint text-2xs leading-relaxed">
              {t("code.inviteLinkHint")}
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <Chip active={inviteScope === "write"} onClick={() => setInviteScope("write")}>
              {t("code.editable")}
            </Chip>
            <Chip active={inviteScope === "read"} onClick={() => setInviteScope("read")}>
              {t("code.readOnlyOption")}
            </Chip>
          </div>
        )}

        <DialogFooter>
          {inviteLink ? (
            <>
              <Button variant="ghost" onClick={() => setInviteLink("")}>
                {t("code.reissue")}
              </Button>
              <Button
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteLink);
                  toast.success(t("code.inviteCopied"));
                }}
              >
                {t("code.copyLink")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setInviteOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button onClick={() => void issueInvite()} disabled={inviteBusy}>
                {inviteBusy ? t("code.issuing") : t("code.generateLink")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <ForkDialog repoId={repoId} repoName={repo.name} open={forkOpen} onOpenChange={setForkOpen} />

    <CodeSearchDialog
      repoId={repoId}
      branch={branch}
      open={codeSearchOpen}
      onOpenChange={setCodeSearchOpen}
      onOpenFile={(nextPath, line) => {
        setCodeSearchOpen(false);
        setSearchParams({ path: nextPath, line: String(line) });
      }}
    />

    {lookupName ? (
      <SymbolLookupDialog
        repoId={repoId}
        name={lookupName}
        open
        onOpenChange={(next) => {
          if (!next) setLookupName(null);
        }}
        onOpenFile={(nextPath, line) => {
          setLookupName(null);
          setSearchParams({ path: nextPath, line: String(line) });
        }}
      />
    ) : null}

    {social ? (
      <SocialDialog
        mode={social}
        repoId={repoId}
        repoName={repo.path}
        open
        onOpenChange={(next) => {
          if (!next) setSocial(null);
        }}
      />
    ) : null}

    {selectedPath ? (
      <>
        <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
          <DialogContent className="max-w-[560px]">
            <DialogHeader>
              <DialogTitle>{t("code.moveTitle")}</DialogTitle>
              <DialogDescription>{t("code.moveHint")}</DialogDescription>
            </DialogHeader>
            <Input
              value={moveTo}
              onChange={(event) => setMoveTo(event.target.value)}
              aria-label={t("code.moveTarget")}
              className="font-mono text-xs"
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setMoveOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button onClick={() => void moveFile()} disabled={!moveTo.trim() || moveTo === selectedPath}>
                {t("code.move")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <FileEditDialog
          repoId={repoId}
          branch={branch}
          path={selectedPath}
          initialContent={file.content}
          open={editOpen}
          onOpenChange={setEditOpen}
          onSaved={() => {
            void blobQuery.refetch();
            void treeQuery.refetch();
            void lastCommitQuery.refetch();
          }}
        />
        <FileHistoryDialog
          repoId={repoId}
          branch={branch}
          path={selectedPath}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
        />
        <FileBlameDialog
          repoId={repoId}
          branch={branch}
          path={selectedPath}
          open={blameOpen}
          onOpenChange={setBlameOpen}
        />
      </>
    ) : null}
    </>
  );
}

/** 页头的仓库统计小按钮（Stars / Forks / Watch）。 */
function RepoStat({ icon: Icon, value, label, onClick }: { icon: LucideIcon; value: number; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="border-edge-1 text-muted hover:border-edge-2 hover:bg-ink-800/40 hover:text-bone-2 inline-flex h-[27px] items-center gap-[5px] rounded-md border px-[7px] text-xs transition-colors"
    >
      <Icon className="text-muted-2 size-3" aria-hidden="true" />
      <span className="font-mono">{value}</span>
    </button>
  );
}

/**
 * 文件树骨架：行高与真实条目一致，缩进按层级循环。
 *
 * 取的是「目录 + 文件」混排的观感：缩进与图标槽都留出来，
 * 数据到达时整列不会因为行高变化而上下抖。
 */
function FileTreeSkeleton({ rows = 7 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-[3px] px-[7px]">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="flex h-[22px] items-center gap-1.5"
          style={{ paddingLeft: `${(index % 3) * 9}px` }}
        >
          <Skeleton className="size-3 flex-none rounded-sm" />
          <Skeleton className="h-2.5" style={{ width: `${46 + ((index * 13) % 40)}%` }} />
        </div>
      ))}
    </div>
  );
}

/**
 * 代码骨架：行号槽 + 参差的代码行。
 *
 * 行宽用取模序列生成：既不整齐划一（像个表格），也不完全随机（显得脏）。
 */
function BlobSkeleton() {
  return (
    <div aria-hidden="true" className="min-h-0 flex-1 overflow-hidden px-3 py-3">
      {Array.from({ length: 18 }).map((_, index) => (
        <div key={index} className="flex items-center gap-4 py-[5px]">
          <Skeleton className="h-2 w-5 flex-none opacity-60" />
          <Skeleton className="h-2" style={{ width: `${22 + ((index * 37) % 56)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** 符号大纲骨架：按层级缩进，行数与常见文件导出的符号数相当。 */
function SymbolsSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-[7px]">
      {[0, 1, 2, 3, 4].map((index) => (
        <div
          key={index}
          className="flex items-center gap-2"
          style={{ paddingLeft: `${(index % 3) * 10}px` }}
        >
          <Skeleton className="size-2.5 flex-none rounded-sm" />
          <Skeleton className="h-2.5" style={{ width: `${40 + ((index * 11) % 34)}%` }} />
        </div>
      ))}
    </div>
  );
}

interface FileTreeRowsProps {
  entries: TreeEntry[];
  repoId: string;
  branch: string;
  /** 已展开的目录路径集合；折叠状态存在页面层，切文件不丢失。 */
  expanded: Set<string>;
  currentPath: string;
  onToggleFolder: (dirPath: string) => void;
  onSelect: (path: string) => void;
}

/**
 * 递归渲染文件树行。
 *
 * 后端 /tree 默认只返回单层，展开目录时由 FolderChildren 按层懒加载。
 */
function FileTreeRows({ entries, repoId, branch, expanded, currentPath, onToggleFolder, onSelect }: FileTreeRowsProps) {
  return (
    <>
      {entries.map((entry) => {
        if (entry.type === "tree") {
          const isExpanded = expanded.has(entry.path);
          return (
            <Fragment key={entry.path}>
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => onToggleFolder(entry.path)}
                className="text-bone-2 hover:bg-ink-800/50 hover:text-bone flex h-[27px] w-full items-center gap-1.5 rounded px-[7px] text-left text-xs font-medium transition-colors"
              >
                <ChevronRight className={cn("text-faint size-3 shrink-0 transition-transform", isExpanded && "rotate-90")} aria-hidden="true" />
                <FolderOpen className="text-muted-2 size-[13px] shrink-0" aria-hidden="true" />
                <span className="truncate">{entry.name}</span>
              </button>
              {isExpanded ? (
                <div className="border-edge-1 ml-3 border-l pl-[7px]">
                  <FolderChildren
                    repoId={repoId}
                    branch={branch}
                    dirPath={entry.path}
                    expanded={expanded}
                    currentPath={currentPath}
                    onToggleFolder={onToggleFolder}
                    onSelect={onSelect}
                  />
                </div>
              ) : null}
            </Fragment>
          );
        }

        const active = entry.path === currentPath;
        return (
          <button
            key={entry.path}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(entry.path)}
            className={cn(
              "flex h-[27px] w-full items-center gap-1.5 rounded px-[7px] text-left text-xs transition-colors",
              active ? "bg-amber/10 text-amber-2" : "text-muted hover:bg-ink-800/50 hover:text-bone-2",
            )}
          >
            <FileIcon className={cn("size-[13px] shrink-0", active ? "text-amber" : "text-muted-2")} aria-hidden="true" />
            <span className="truncate">{entry.path.split("/").pop()}</span>
          </button>
        );
      })}
    </>
  );
}

/** 单个展开目录的子层内容：懒加载 + 按层缓存（queryKey 含目录路径）。 */
function FolderChildren({
  repoId,
  branch,
  dirPath,
  expanded,
  currentPath,
  onToggleFolder,
  onSelect,
}: Omit<FileTreeRowsProps, "entries"> & { dirPath: string }) {
  const { t } = useTranslation();
  const dirQuery = useApiQuery<TreeResponse>({
    queryKey: ["code", repoId, "tree", branch, dirPath],
    queryFn: () => fetchTree(repoId, branch, dirPath),
  });

  if (dirQuery.isPending) return <FileTreeSkeleton rows={4} />;
  if (dirQuery.error || !dirQuery.data) {
    return (
      <button
        type="button"
        onClick={() => void dirQuery.refetch()}
        className="text-muted-2 hover:text-amber-2 w-full rounded px-[7px] py-1 text-left text-xs transition-colors hover:underline"
      >
        {t("code.tapToRetry")}
      </button>
    );
  }

  return (
    <FileTreeRows
      entries={dirQuery.data.entries}
      repoId={repoId}
      branch={branch}
      expanded={expanded}
      currentPath={currentPath}
      onToggleFolder={onToggleFolder}
      onSelect={onSelect}
    />
  );
}

/**
 * 过滤结果显示：走一次递归 /tree，按全路径匹配关键词。
 *
 * 与树视图不同，这里展示的是扁平命中列表（`backend/app/main.py` 这样的全路径），
 * 因为用户搜 `app` 时想看的是深层文件，而不是某个恰好叫 app 的顶层目录。
 */
function FileFilterResults({
  query,
  term,
  currentPath,
  onSelect,
}: {
  query: ReturnType<typeof useApiQuery<TreeResponse>>;
  term: string;
  currentPath: string;
  onSelect: (path: string) => void;
}) {
  const { t } = useTranslation();
  const hits = useMemo(() => {
    const entries = query.data?.entries ?? [];
    return entries.filter((entry) => entry.path.toLowerCase().includes(term));
  }, [query.data, term]);

  if (query.isPending) return <FileTreeSkeleton rows={6} />;
  if (query.error || !query.data) {
    return (
      <button
        type="button"
        onClick={() => void query.refetch()}
        className="text-muted-2 hover:text-amber-2 w-full rounded px-[7px] py-1 text-left text-xs transition-colors hover:underline"
      >
        {t("code.tapToRetry")}
      </button>
    );
  }
  if (hits.length === 0) {
    return <p className="text-muted-2 px-[7px] py-1 text-xs">{t("code.filterNoMatch")}</p>;
  }
  return (
    <div className="flex flex-col gap-px">
      {hits.map((entry) => {
        const active = entry.path === currentPath;
        const cut = entry.path.lastIndexOf("/");
        return (
          <button
            key={entry.path}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(entry.path)}
            className={cn(
              "flex h-[27px] w-full items-center gap-1.5 rounded px-[7px] text-left text-xs transition-colors",
              active ? "bg-amber/10 text-amber-2" : "text-muted hover:bg-ink-800/50 hover:text-bone-2",
            )}
          >
            <FileIcon className={cn("size-[13px] shrink-0", active ? "text-amber" : "text-muted-2")} aria-hidden="true" />
            {cut > 0 ? (
              <>
                <span className="text-faint truncate font-mono">{entry.path.slice(0, cut + 1)}</span>
                <span className="truncate">{entry.path.slice(cut + 1)}</span>
              </>
            ) : (
              <span className="truncate">{entry.path}</span>
            )}
          </button>
        );
      })}
      {query.data.truncated ? (
        <p className="text-faint px-[7px] pt-1 text-2xs">{t("code.filterTruncated")}</p>
      ) : null}
    </div>
  );
}

interface CodePanelProps {
  tab: DockTab;
  file: CodeFile;
  lastCommit: CommitInfo | null;
  /** 最近提交仍在取数：事实面板显示占位，而不是「—」。 */
  lastCommitLoading: boolean;
  symbolsQuery: ReturnType<typeof useApiQuery<SymbolsResponse>>;
  /** 符号点击后滚动到对应行。 */
  onJumpToLine: (line: number) => void;
  /** 打开符号的定义/引用查询。 */
  onLookup: (name: string) => void;
}

/** Stage 右缘面板：符号大纲 / 文件事实 / Agent 提问。 */
function CodePanel({
  tab,
  file,
  lastCommit,
  lastCommitLoading,
  symbolsQuery,
  onJumpToLine,
  onLookup,
}: CodePanelProps) {
  if (tab.id === "facts")
    return <FactsPane file={file} lastCommit={lastCommit} lastCommitLoading={lastCommitLoading} />;
  if (tab.id === "agent") return <AgentPane path={file.path} />;
  return (
    <SymbolsPane
      file={file}
      symbolsQuery={symbolsQuery}
      onJump={onJumpToLine}
      onLookup={onLookup}
    />
  );
}

/** 符号面板：本文件的符号大纲。 */
function SymbolsPane({
  file,
  symbolsQuery,
  onJump,
  onLookup,
}: {
  file: CodeFile;
  symbolsQuery: ReturnType<typeof useApiQuery<SymbolsResponse>>;
  onJump: (line: number) => void;
  onLookup: (name: string) => void;
}) {
  const { t } = useTranslation();
  const jump = (node: SymbolNode) => onJump(node.line);

  return (
    <RailBlock>
      <div className="mb-2.5 flex items-center gap-[9px]">
        <h3 className="text-muted-2 text-2xs font-semibold tracking-[0.15em] uppercase">{t("code.outlineTitle")}</h3>
        <span className="rounded-full bg-bone/[0.06] px-1.5 font-mono text-2xs leading-[15px] text-muted-2">{file.symbols.length}</span>
      </div>
      {!file.path ? (
        <p className="text-muted-2 text-xs">{t("code.selectFileFirst")}</p>
      ) : symbolsQuery.isPending ? (
        <SymbolsSkeleton />
      ) : symbolsQuery.error ? (
        <button
          type="button"
          onClick={() => void symbolsQuery.refetch()}
          className="text-muted-2 hover:text-amber-2 text-xs transition-colors hover:underline"
        >
          {t("code.tapToRetry")}
        </button>
      ) : file.symbols.length === 0 ? (
        <p className="text-muted-2 text-xs">{t("code.noSymbols")}</p>
      ) : (
        <div className="flex flex-col gap-[3px]">
          {file.symbols.map((node) => (
            <SymbolNodeRow key={`${node.name}-${node.line}`} node={node} onJump={jump} onLookup={onLookup} />
          ))}
        </div>
      )}
    </RailBlock>
  );
}

/** 符号树行：类带轻微底色与子级缩进，函数/常量平铺。 */
function SymbolNodeRow({
  node,
  onJump,
  onLookup,
}: {
  node: SymbolNode;
  onJump: (node: SymbolNode) => void;
  onLookup: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => onJump(node)}
        className={cn(
          "flex h-6 w-full items-center gap-[7px] rounded px-1.5 text-left transition-colors hover:bg-ink-800/55 hover:text-bone-2",
          node.kind === "class" ? "bg-bone/[0.03] text-bone-2" : "text-muted",
        )}
      >
        {node.kind === "class" ? (
          <BookOpen className="size-3 shrink-0 text-amber-3" aria-hidden="true" />
        ) : node.kind === "const" ? (
          <Tag className="text-faint size-3 shrink-0" aria-hidden="true" />
        ) : (
          <Braces className="text-faint size-3 shrink-0" aria-hidden="true" />
        )}
        <span className={cn("truncate font-mono", node.kind === "class" ? "text-xs font-medium" : "text-2xs")}>{node.name}</span>
        <span className="text-faint ml-auto font-mono text-2xs">{node.line}</span>
        <span
          role="button"
          tabIndex={0}
          aria-label={t("code.lookupAria", { name: node.name })}
          className="text-faint hover:text-amber-2 shrink-0 transition-colors"
          onClick={(event) => {
            event.stopPropagation();
            onLookup(node.name);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              onLookup(node.name);
            }
          }}
        >
          <Link2 className="size-3" aria-hidden="true" />
        </span>
      </button>
      {node.children?.length ? (
        <div className="border-edge-2 ml-[10px] flex flex-col gap-px border-l pb-1 pl-[9px]">
          {node.children.map((child) => (
            <SymbolNodeRow key={`${child.name}-${child.line}`} node={child} onJump={onJump} onLookup={onLookup} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 文件事实面板：最近提交（commits?path=）+ 语言/大小（blob）。 */
function FactsPane({
  file,
  lastCommit,
  lastCommitLoading,
}: {
  file: CodeFile;
  lastCommit: CommitInfo | null;
  lastCommitLoading: boolean;
}) {
  const { t } = useTranslation();
  const provenance = [
    {
      key: t("code.recentChanges"),
      value: lastCommitLoading ? (
        <>
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="mt-1.5 h-2.5 w-40" />
        </>
      ) : lastCommit ? (
        <>
          <span className="font-mono">{lastCommit.sha.slice(0, 7)}</span> · {formatRelative(lastCommit.author?.date)}
          <br />
          {lastCommit.message.split("\n")[0]}
        </>
      ) : (
        "—"
      ),
    },
    {
      key: t("code.authorLabel"),
      value: lastCommitLoading ? <Skeleton className="h-2.5 w-20" /> : (lastCommit?.author?.name ?? "—"),
    },
    { key: t("code.languageLabel"), value: file.lang || "—" },
    { key: t("code.sizeLabel"), value: file.size || "—" },
  ];

  return (
    <RailBlock title={t("code.sourceTitle")}>
      <dl>
        {provenance.map((item) => (
          <div key={item.key} className="border-edge-1 border-t py-[7px] first:border-t-0 first:pt-0">
            <dt className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">{item.key}</dt>
            <dd className="text-bone-2 mt-0.5 text-xs leading-[1.45]">{item.value}</dd>
          </div>
        ))}
      </dl>
    </RailBlock>
  );
}

/**
 * Agent 面板：就当前文件发起一次 Agent 运行。
 *
 * 仓库问答没有独立端点，创建走 agent_controller 的作业接口；作业的推进、
 * 工具轨迹与写工具审批都在 Agent 控制台承载，这里只负责发起并跳过去。
 */
function AgentPane({ path }: { path: string }) {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState(() => i18n.t("code.agentPromptDefault", { path }));
  const [pending, setPending] = useState(false);

  const submit = async () => {
    const text = prompt.trim();
    if (!repo || !text || pending) return;
    setPending(true);
    try {
      const res = await api.POST("/api/v1/repositories/{repo_id}/agent/jobs", {
        params: { path: { repo_id: repo.id } },
        body: { prompt: text, model: null, budget_tier: "standard" },
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail ?? t("code.agentCreateFailed");
        throw new Error(detail);
      }
      const job = res.data as { id?: string } | undefined;
      toast.success(t("code.agentCreated"));
      navigate(job?.id ? `/agent?job=${job.id}` : "/agent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("code.agentCreateFailed"));
    } finally {
      setPending(false);
    }
  };

  return (
    <RailBlock>
      <div className="flex items-center gap-2">
        <span className="border-amber/30 bg-amber/10 text-amber grid size-[25px] shrink-0 place-items-center rounded-full border" aria-hidden="true">
          <Bot className="size-[13px]" />
        </span>
        <div className="min-w-0">
          <strong className="text-bone-2 block text-xs font-semibold leading-tight">Kustos Agent</strong>
          <span className="text-muted-2 block text-2xs">
            {repo ? t("code.runOnRepo", { repo: repo.path }) : t("code.noRepoSelected")}
          </span>
        </div>
        <Lamp tone={pending ? "warn" : "neutral"} live={pending} className="ml-auto" />
      </div>
      <form
        className="mt-2.5 flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          rows={3}
          aria-label={t("code.dockAgentAria")}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={t("code.askAboutPath", { path })}
          className="border-edge-2 bg-ink-900/70 text-bone focus:border-amber/40 min-h-[58px] resize-none rounded-md border p-2 text-xs focus-visible:outline-none transition-colors placeholder:text-muted-2"
        />
        <button
          type="submit"
          disabled={!repo || !prompt.trim() || pending}
          className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 inline-flex h-[27px] items-center justify-center gap-[7px] rounded-md border px-2.5 text-xs font-semibold text-ink-950 transition-colors disabled:pointer-events-none disabled:opacity-60"
        >
          <Send className="size-3" aria-hidden="true" />
          {pending ? t("code.creatingRun") : t("code.askKustos")}
        </button>
      </form>
      <div className="border-edge-1 mt-2.5 flex flex-col gap-1.5 border-t pt-2.5">
        <p className="text-muted-2 text-2xs leading-[1.5]">
          {t("code.agentContinues")}
        </p>
      </div>
      <p className="text-muted-2 mt-3 text-2xs leading-[1.5]">{t("code.writeToolsPause")}</p>
    </RailBlock>
  );
}
