import { Paperclip, Tag } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";

import { MarkdownComposer } from "@/components/editor/markdown-composer";
import { Chip, Lamp } from "@/components/kit/kit";
import { ErrorState } from "@/components/kit/error-state";
import { SkeletonText } from "@/components/kit/skeletons";
import { RepoTabs } from "@/components/layout/repo-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, getAccessToken } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import i18n from "@/lib/i18n";
import { relativeTime } from "@/features/issue/api";
import { Markdown } from "@/lib/markdown/markdown";
import { cn } from "@/lib/utils";
import { useRepoStore } from "@/stores/repo-store";

/**
 * Release 页。
 *
 * 列表、创建与附件的上传/下载直接对接 release_controller（分页壳与 Issue 列表同构）。
 * 单条详情、编辑、删除与附件管理见 release-detail-page。
 */

/** 后端 release（release_service.build_release_response）。 */
interface ReleaseDto {
  id: string;
  release_number: number;
  tag_name: string;
  name: string;
  description: string | null;
  author: { id: string | null; username: string | null } | null;
  commit_hash: string | null;
  is_draft: boolean;
  is_prerelease: boolean;
  created_at: string | null;
  updated_at: string | null;
  /** 列表接口带 include_assets=true，附件元数据随行返回。 */
  assets?: ReleaseAssetDto[];
}

/** Release 附件（release_service.build_asset_response）。 */
interface ReleaseAssetDto {
  id: string;
  name: string;
  file_size: number;
  content_type: string;
  download_count: number;
}

interface ReleasePage {
  items: ReleaseDto[];
  total: number;
  page: number;
  pages: number;
  has_next: boolean;
  has_prev: boolean;
}

/** 拉取 Release 列表；草稿需要显式请求，默认只列已发布。 */
async function fetchReleases(repoId: string, page: number, includeDrafts: boolean): Promise<ReleasePage> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/releases", {
    params: {
      path: { repo_id: repoId },
      query: { page, limit: 20, include_drafts: includeDrafts },
    },
  });
  if (res.error) {
    const detail = (res.error as { detail?: string }).detail;
    throw new Error(detail ?? i18n.t("release.loadFailed"));
  }
  const payload = res.data as Partial<ReleasePage> | null;
  return {
    items: payload?.items ?? [],
    total: payload?.total ?? 0,
    page: payload?.page ?? page,
    pages: payload?.pages ?? 0,
    has_next: payload?.has_next ?? false,
    has_prev: payload?.has_prev ?? false,
  };
}

/** 创建 Release；`create_git_tag` 让后端同时打标签。 */
async function createRelease(
  repoId: string,
  input: { tagName: string; name: string; description: string; isDraft: boolean; isPrerelease: boolean },
): Promise<ReleaseDto> {
  const res = await api.POST("/api/v1/repositories/{repo_id}/releases", {
    params: { path: { repo_id: repoId } },
    body: {
      tag_name: input.tagName,
      name: input.name,
      description: input.description || null,
      is_draft: input.isDraft,
      is_prerelease: input.isPrerelease,
      create_git_tag: true,
    },
  });
  if (res.error) {
    const detail = (res.error as { detail?: string }).detail;
    throw new Error(detail ?? i18n.t("release.createFailed"));
  }
  return res.data as ReleaseDto;
}

/**
 * 发布列表骨架：标签 + 标题 + 右侧元信息、描述段、附件胶囊。
 *
 * 与真实条目同高同缩进，数据到达时列表不会整体上移。
 */
function ReleaseRowsSkeleton() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <div key={row} className="border-edge-1 border-b px-4 py-3.5 last:border-b-0">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="ml-auto h-2 w-28" />
          </div>
          <SkeletonText lines={2} className="mt-2.5 max-w-[80ch]" />
          <div className="mt-2 flex items-center gap-1.5">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ReleasesPage() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const repoId = repo?.id ?? "";

  const listQuery = useApiQuery<ReleasePage>({
    queryKey: ["releases", repoId, page, includeDrafts],
    enabled: !!repoId,
    queryFn: () => fetchReleases(repoId, page, includeDrafts),
  });

  const createMutation = useApiMutation<
    ReleaseDto,
    { tagName: string; name: string; description: string; isDraft: boolean; isPrerelease: boolean }
  >((input) => createRelease(repoId, input), {
    onSuccess: (release) => {
      toast.success(t("release.created", { tag: release.tag_name }));
      void queryClient.invalidateQueries({ queryKey: ["releases", repoId] });
      setCreateOpen(false);
    },
    onError: (error) => toast.error(error.message),
  });

  // 附件：同一个隐藏 input 复用，上传目标由 uploadTarget 指出
  const assetInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTarget, setUploadTarget] = useState<ReleaseDto | null>(null);

  const pickAssetFile = (release: ReleaseDto) => {
    setUploadTarget(release);
    assetInputRef.current?.click();
  };

  const uploadAsset = async (file: File) => {
    const target = uploadTarget;
    if (!target) return;
    const token = getAccessToken();
    const form = new FormData();
    form.append("file", file);
    // multipart 走原生 fetch：openapi 客户端只拼 JSON 请求体
    const res = await fetch(
      `/api/v1/repositories/${repoId}/releases/${target.release_number}/assets/upload`,
      {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: form,
      },
    );
    if (!res.ok) {
      toast.error(t("release.uploadFailed"));
      return;
    }
    toast.success(t("release.uploaded"));
    void queryClient.invalidateQueries({ queryKey: ["releases", repoId] });
  };

  /** 下载要带令牌，直接开链接会 401，所以取 blob 再触发保存。 */
  const downloadAsset = async (release: ReleaseDto, asset: ReleaseAssetDto) => {
    const token = getAccessToken();
    const res = await fetch(
      `/api/v1/repositories/${repoId}/releases/${release.release_number}/assets/${asset.id}/download`,
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    );
    if (!res.ok) {
      toast.error(t("release.downloadFailed"));
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = asset.name;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (!repo) {
    return (
      <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px]">
        <h1 className="font-display text-bone text-[clamp(1.7rem,2.6vw,2.3rem)] font-medium tracking-[-0.028em] leading-none">
          Release
        </h1>
        <p className="text-muted-2 mt-4 text-sm">{t("common.noRepoSelected")}</p>
      </div>
    );
  }

  const releases = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  return (
    <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <header className="mb-[22px] flex items-end justify-between gap-8">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">{repo.name}</p>
          <div className="mt-1.5 flex items-center gap-3">
            <h1 className="font-display text-bone text-[clamp(1.7rem,2.6vw,2.3rem)] font-medium tracking-[-0.028em] leading-none">
              Release
            </h1>
            <span className="border-edge-2 text-muted inline-flex h-[19px] items-center rounded-full border px-2 font-mono text-2xs">
              {total}
            </span>
          </div>
          <nav className="mt-3 flex items-center gap-2 text-xs" aria-label={t("common.repoPageNav")}>
            <Link to={`/${repo.path}/code`} className="text-muted-2 hover:text-amber-2 transition-colors">
              {repo.path}
            </Link>
            <span className="text-faint">/</span>
            <span className="text-bone-2">Releases</span>
          </nav>
        </div>
        <div className="flex flex-none items-center gap-2">
          <Chip
            active={includeDrafts}
            onClick={() => {
              setIncludeDrafts((value) => !value);
              setPage(1);
            }}
          >
            {t("release.includeDrafts")}
          </Chip>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            {t("release.newRelease")}
          </Button>
        </div>
      </header>

      <RepoTabs />

      <div className="border-edge-2 bg-ink-900/50 overflow-hidden rounded-[12px] border">
        <div className="border-edge-2 flex items-center gap-2.5 border-b px-4 py-2.5">
          <Lamp tone={releases.length ? "good" : "neutral"} />
          <span className="text-muted-2 font-mono text-2xs">
            {listQuery.isLoading
              ? t("common.loading")
              : t("release.showing", { shown: releases.length, total })}
          </span>
          <span className="from-edge-1 ml-auto h-px flex-1 bg-gradient-to-r to-transparent" aria-hidden="true" />
        </div>

        {listQuery.isError ? (
          <ErrorState
            title={t("release.loadFailed")}
            message={listQuery.error?.message}
            onRetry={() => void listQuery.refetch()}
          />
        ) : listQuery.isLoading ? (
          <ReleaseRowsSkeleton />
        ) : releases.length === 0 ? (
          <p className="text-muted-2 px-4 py-12 text-center text-xs">
            {t("release.empty")}
          </p>
        ) : (
          <ul>
            {releases.map((release) => (
              <li key={release.id} className="border-edge-1 border-b px-4 py-3.5 last:border-b-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={String(release.release_number)}
                    className="hover:text-amber-2 inline-flex items-center gap-2"
                  >
                    <span className="text-amber-2 inline-flex items-center gap-1.5 font-mono text-sm">
                      <Tag className="size-[13px]" aria-hidden="true" />
                      {release.tag_name}
                    </span>
                    <span className="text-bone-2 text-base font-medium">{release.name}</span>
                  </Link>
                  {release.is_draft ? (
                    <span className="border-edge-2 text-muted-2 inline-flex h-[17px] items-center rounded-full border px-1.5 text-2xs">
                      {t("release.draft")}
                    </span>
                  ) : null}
                  {release.is_prerelease ? (
                    <span className="border-amber/30 bg-amber/10 text-amber-2 inline-flex h-[17px] items-center rounded-full border px-1.5 text-2xs">
                      {t("release.prerelease")}
                    </span>
                  ) : null}
                  <span className="text-faint ml-auto font-mono text-2xs">
                    #{release.release_number} · {release.author?.username ?? "unknown"} ·{" "}
                    {relativeTime(release.created_at)}
                  </span>
                </div>
                {release.description ? (
                  <div className={cn("text-muted mt-2 max-w-[80ch] text-xs leading-[1.6]")}>
                    <Markdown content={release.description} />
                  </div>
                ) : null}

                {/* 附件：已上传的按名称列出，点击即下载；右侧上传入口按行复用 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {release.assets?.map((asset) => (
                    <button
                      key={asset.id}
                      type="button"
                      onClick={() => void downloadAsset(release, asset)}
                      className="border-edge-2 text-muted-2 hover:border-edge-3 hover:text-bone-2 inline-flex h-[20px] items-center gap-1 rounded-full border px-2 font-mono text-2xs transition-colors"
                    >
                      <Paperclip className="size-[10px]" aria-hidden="true" />
                      {asset.name}
                      <span className="text-faint">{formatSize(asset.file_size)}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => pickAssetFile(release)}
                    className="text-faint hover:text-amber-2 inline-flex h-[20px] items-center gap-1 px-1 font-mono text-2xs transition-colors"
                  >
                    + {t("release.uploadAttachment")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="border-edge-2 text-faint flex items-center gap-2 border-t px-4 py-2 font-mono text-2xs">
          <button
            type="button"
            disabled={!listQuery.data?.has_prev}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
            className="hover:text-bone disabled:opacity-40"
          >
            {t("release.prev")}
          </button>
          <span>
            {listQuery.data?.page ?? page} / {Math.max(listQuery.data?.pages ?? 1, 1)}
          </span>
          <button
            type="button"
            disabled={!listQuery.data?.has_next}
            onClick={() => setPage((value) => value + 1)}
            className="hover:text-bone disabled:opacity-40"
          >
            {t("release.next")}
          </button>
        </div>
      </div>

      <CreateReleaseDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        pending={createMutation.isPending}
        repoId={repoId}
        repoPath={repo?.path}
        onSubmit={(input) => createMutation.mutate(input)}
      />

      <input
        ref={assetInputRef}
        type="file"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void uploadAsset(file);
          event.target.value = "";
        }}
      />
    </div>
  );
}

/** 字节数转紧凑可读大小（附件胶囊用）。 */
function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}K`;
  return `${(bytes / 1024 / 1024).toFixed(1)}M`;
}

/** 新建 Release 弹窗：标签名 + 标题 + 说明（Markdown）+ 草稿/预发布。 */
function CreateReleaseDialog({
  open,
  onOpenChange,
  pending,
  repoId,
  repoPath,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  repoId: string;
  repoPath?: string;
  onSubmit: (input: {
    tagName: string;
    name: string;
    description: string;
    isDraft: boolean;
    isPrerelease: boolean;
  }) => void;
}) {
  const { t } = useTranslation();
  const [tagName, setTagName] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [isPrerelease, setIsPrerelease] = useState(false);

  const submit = () => {
    if (!tagName.trim() || !name.trim() || pending) return;
    onSubmit({ tagName: tagName.trim(), name: name.trim(), description, isDraft, isPrerelease });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("release.newRelease")}</DialogTitle>
          <DialogDescription>{t("release.newHint")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input
            value={tagName}
            onChange={(event) => setTagName(event.target.value)}
            placeholder="v0.1.0"
            aria-label={t("release.tagName")}
          />
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("release.releaseTitle")}
            aria-label={t("release.releaseTitle")}
          />
          <MarkdownComposer
            value={description}
            onChange={setDescription}
            onSubmit={submit}
            placeholder={t("release.notesPlaceholder")}
            sendLabel={t("common.create")}
            hint={t("release.descriptionHint")}
            defaultExpanded
            hideSubmit
            repoId={repoId}
            repoPath={repoPath}
          />
          <div className="flex items-center gap-1.5">
            <Chip active={isDraft} onClick={() => setIsDraft((value) => !value)}>
              {t("release.draft")}
            </Chip>
            <Chip active={isPrerelease} onClick={() => setIsPrerelease((value) => !value)}>
              {t("release.prerelease")}
            </Chip>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} disabled={!tagName.trim() || !name.trim() || pending}>
            {pending ? t("common.creating") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
