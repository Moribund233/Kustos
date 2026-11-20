import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SkeletonRows } from "@/components/kit/skeletons";
import { Input } from "@/components/ui/input";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { formatRelative } from "@/lib/datetime/format";
import { useRepoStore } from "@/stores/repo-store";

interface ForkRow {
  id: string;
  name: string;
  path: string;
  updated_at: string | null;
}

interface ForkPage {
  items?: ForkRow[];
  total?: number;
}

interface ForkSource {
  id: string;
  name: string;
  path: string;
}

/**
 * Fork 管理。
 *
 * Fork 会复制 Git 仓库与数据行；如果当前仓库本身是 Fork，可从这里同步上游。
 * 列表来自 `GET /forks`，源仓库来自 `GET /forks/source`。
 */
export function ForkDialog({
  repoId,
  repoName,
  open,
  onOpenChange,
}: {
  repoId: string;
  repoName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const loadRepos = useRepoStore((state) => state.load);
  const { t } = useTranslation();
  const [name, setName] = useState(`${repoName}-fork`);

  const forksQuery = useApiQuery<ForkRow[]>({
    queryKey: ["forks", repoId],
    enabled: open && !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/forks", {
        params: { path: { repo_id: repoId }, query: { page: 1, limit: 50 } },
      });
      if (res.error) throw new Error(t("code.forkLoadFailed"));
      return (res.data as ForkPage | undefined)?.items ?? [];
    },
  });

  const sourceQuery = useApiQuery<ForkSource | null>({
    queryKey: ["fork-source", repoId],
    enabled: open && !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/forks/source", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) return null;
      return (res.data as ForkSource | null) ?? null;
    },
  });

  const forkMutation = useApiMutation<ForkRow, void>(
    async () => {
      const res = await api.POST("/api/v1/repositories/{repo_id}/forks", {
        params: { path: { repo_id: repoId } },
        body: { name: name.trim(), is_public: undefined } as never,
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("code.forkFailed"));
      }
      return res.data as ForkRow;
    },
    {
      onSuccess: async (fork) => {
        toast.success(t("code.forkCreated", { path: fork.path }));
        await loadRepos();
        onOpenChange(false);
        navigate(`/${fork.path}/code`);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const syncMutation = useApiMutation<void, void>(
    async () => {
      const res = await api.POST("/api/v1/repositories/{repo_id}/forks/sync", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("code.syncFailed"));
      }
    },
    {
      onSuccess: () => {
        toast.success(t("code.synced"));
        void queryClient.invalidateQueries({ queryKey: ["forks", repoId] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const forks = forksQuery.data ?? [];
  const source = sourceQuery.data;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("code.fork")}</DialogTitle>
          <DialogDescription>
            <span className="font-mono">{repoName}</span> · {t("code.forkHint")}
          </DialogDescription>
        </DialogHeader>

        {source ? (
          <div className="border-edge-1 flex items-center gap-2 rounded-md border px-3 py-2">
            <span className="text-muted text-xs">
              {t("code.forkedFrom")} <span className="text-bone-2 font-mono">{source.path}</span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => syncMutation.mutate()}
              disabled={syncMutation.isPending}
            >
              {t("code.syncUpstream")}
            </Button>
          </div>
        ) : null}

        <div className="border-edge-1 max-h-[240px] min-h-[80px] overflow-auto rounded-md border">
          {forksQuery.isLoading ? (
            <SkeletonRows
              rows={3}
              leading="glyph"
              meta={false}
              className="p-3"
              rowClassName="px-0 py-2.5"
            />
          ) : forks.length === 0 ? (
            <p className="text-muted-2 p-3 text-xs">{t("code.noForks")}</p>
          ) : (
            <ul>
              {forks.map((fork) => (
                <li
                  key={fork.id}
                  className="border-edge-1 flex items-center gap-2 border-b px-3 py-2 last:border-b-0"
                >
                  <span className="text-bone-2 min-w-0 flex-1 truncate font-mono text-xs">
                    {fork.path}
                  </span>
                  <span className="text-faint text-2xs">{formatRelative(fork.updated_at ?? "")}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("code.forkName")}
            aria-label={t("code.forkName")}
            className="h-8 font-mono text-xs"
          />
          <Button
            size="sm"
            onClick={() => forkMutation.mutate()}
            disabled={!name.trim() || forkMutation.isPending}
          >
            {forkMutation.isPending ? t("code.forking") : t("code.createFork")}
          </Button>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
