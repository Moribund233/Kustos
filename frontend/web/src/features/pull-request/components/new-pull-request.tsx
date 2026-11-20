import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslation } from "react-i18next";

import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { useRepoStore } from "@/stores/repo-store";

/** GET /branches 的列表项（分支名 + 保护标志）。 */
interface BranchRow {
  name: string;
  is_default?: boolean;
  is_protected?: boolean;
}

const SELECT_CLASS =
  "h-9 w-full gap-1.5 border-edge-2 bg-ink-950/60 px-2.5 text-sm font-normal";

/** Radix Select 的 value 不允许空串：源分支未定时用哨兵顶上，提交判回空串。 */
const BRANCH_NONE = "__none__";

/**
 * 新建 Pull Request。
 *
 * 源/目标分支来自仓库分支列表；目标默认仓库默认分支，源默认第一个非默认分支。
 * 创建成功后跳到该 PR 详情（列表轮询在父页面）。
 */
export function NewPullRequestButton({
  repoId,
  defaultBranch,
}: {
  repoId: string;
  defaultBranch: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        新建 Pull Request
      </Button>
      <NewPullRequestDialog
        repoId={repoId}
        defaultBranch={defaultBranch}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

export function NewPullRequestDialog({
  repoId,
  defaultBranch,
  open,
  onOpenChange,
}: {
  repoId: string;
  defaultBranch: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // 成功后跳 PR 详情：地址要带仓库前缀，列表页才知道自己在哪个仓库
  const repoPath = useRepoStore((state) => state.current?.path ?? null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sourceBranch, setSourceBranch] = useState("");
  const [targetBranch, setTargetBranch] = useState(defaultBranch);

  const branchesQuery = useApiQuery<BranchRow[]>({
    queryKey: ["branches", repoId],
    enabled: open && !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/branches", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) throw new Error(t("settings.branchLoadFailed"));
      return (Array.isArray(res.data) ? res.data : []) as BranchRow[];
    },
  });

  // 打开时重置表单；分支列表到达后仅在源分支仍为空时预填，避免覆盖用户已输入
  useEffect(() => {
    if (!open) return;
    setTitle("");
    setDescription("");
    setTargetBranch(defaultBranch);
    setSourceBranch("");
  }, [open, defaultBranch]);

  useEffect(() => {
    if (!open) return;
    const branches = branchesQuery.data ?? [];
    const candidate = branches.find((branch) => branch.name !== defaultBranch)?.name ?? "";
    setSourceBranch((prev) => prev || candidate);
  }, [open, defaultBranch, branchesQuery.data]);

  const createMutation = useApiMutation<number, void>(
    async () => {
      const res = await api.POST("/api/v1/repositories/{repo_id}/pull-requests", {
        params: { path: { repo_id: repoId } },
        body: {
          title: title.trim(),
          description: description.trim() || null,
          source_branch: sourceBranch,
          target_branch: targetBranch,
        } as never,
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("pullRequest.createFailed"));
      }
      const payload = res.data as { pr_number?: number } | undefined;
      if (!payload?.pr_number) throw new Error(t("pullRequest.missingNumber"));
      return payload.pr_number;
    },
    {
      onSuccess: (prNumber) => {
        toast.success(t("pullRequest.created", { number: prNumber }));
        void queryClient.invalidateQueries({ queryKey: ["pull-requests", repoId] });
        onOpenChange(false);
        navigate(`${repoPath ? `/${repoPath}` : ""}/pull-requests?pr=${prNumber}`);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const branches = branchesQuery.data ?? [];
  const canSubmit =
    !!title.trim() && !!sourceBranch && !!targetBranch && sourceBranch !== targetBranch;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("pullRequest.newTitle")}</DialogTitle>
          <DialogDescription>
            {t("pullRequest.newHint")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("pullRequest.titleLabel")}
            aria-label={t("pullRequest.titleLabel")}
          />
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={4}
            placeholder={t("pullRequest.descriptionPlaceholder")}
            aria-label={t("pullRequest.descriptionPlaceholder")}
            className="border-edge-2 bg-ink-950/60 text-bone placeholder:text-muted-2 focus:border-amber/40 min-h-[90px] w-full resize-none rounded-md border px-2.5 py-2 text-sm transition-colors focus-visible:outline-none"
          />
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
                {t("pullRequest.sourceBranch")}
              </span>
              <Select
                value={sourceBranch || BRANCH_NONE}
                onValueChange={(value) => setSourceBranch(value === BRANCH_NONE ? "" : value)}
              >
                <SelectTrigger aria-label={t("pullRequest.sourceBranch")} className={SELECT_CLASS}>
                  <SelectValue placeholder={t("pullRequest.chooseBranch")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BRANCH_NONE}>{t("pullRequest.chooseBranch")}</SelectItem>
                  {branches
                    .filter((branch) => branch.name !== targetBranch)
                    .map((branch) => (
                      <SelectItem key={branch.name} value={branch.name}>
                        {branch.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
                {t("pullRequest.targetBranch")}
              </span>
              <Select value={targetBranch} onValueChange={setTargetBranch}>
                <SelectTrigger aria-label={t("pullRequest.targetBranch")} className={SELECT_CLASS}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {branches
                    .filter((branch) => branch.name !== sourceBranch)
                    .map((branch) => (
                      <SelectItem key={branch.name} value={branch.name}>
                        {branch.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {branches.length > 0 && branches.every((branch) => branch.name === defaultBranch) ? (
            <p className="text-amber-2 text-xs">{t("pullRequest.onlyDefaultBranch")}</p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => createMutation.mutate()}
            disabled={!canSubmit || createMutation.isPending}
          >
            {createMutation.isPending ? t("common.creating") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
