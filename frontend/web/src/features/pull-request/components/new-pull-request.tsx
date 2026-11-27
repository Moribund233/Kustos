import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import { MarkdownComposer } from "@/components/editor/markdown-composer";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { shortHash } from "@/lib/hash";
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
 * 创建 PR 的表单本体。
 *
 * 源/目标分支来自仓库分支列表；目标默认仓库默认分支，源默认第一个非默认分支。
 * 创建成功后跳到该 PR 详情。独立页面与列表空态入口共用这一份表单。
 */
function PullRequestForm({
  repoId,
  defaultBranch,
  onCancel,
}: {
  repoId: string;
  defaultBranch: string;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const repoPath = useRepoStore((state) => state.current?.path ?? null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sourceBranch, setSourceBranch] = useState("");
  const [targetBranch, setTargetBranch] = useState(defaultBranch);

  const branchesQuery = useApiQuery<BranchRow[]>({
    queryKey: ["branches", repoId],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/branches", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) throw new Error(t("settings.branchLoadFailed"));
      return (Array.isArray(res.data) ? res.data : []) as BranchRow[];
    },
  });

  // 切换仓库时重置表单，并仅在源分支仍为空时预填，避免覆盖用户输入
  useEffect(() => {
    setTitle("");
    setDescription("");
    setTargetBranch(defaultBranch);
    setSourceBranch("");
  }, [repoId, defaultBranch]);

  useEffect(() => {
    const branches = branchesQuery.data ?? [];
    const candidate = branches.find((branch) => branch.name !== defaultBranch)?.name ?? "";
    setSourceBranch((prev) => prev || candidate);
  }, [defaultBranch, branchesQuery.data]);

  const createMutation = useApiMutation<string, void>(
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
      const payload = res.data as { pr_number?: string } | undefined;
      if (!payload?.pr_number) throw new Error(t("pullRequest.missingNumber"));
      return payload.pr_number;
    },
    {
      onSuccess: (prNumber) => {
        toast.success(t("pullRequest.created", { number: shortHash(prNumber) }));
        void queryClient.invalidateQueries({ queryKey: ["pull-requests", repoId] });
        navigate(`${repoPath ? `/${repoPath}` : ""}/pull-requests?pr=${prNumber}`);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const branches = branchesQuery.data ?? [];
  const canSubmit =
    !!title.trim() && !!sourceBranch && !!targetBranch && sourceBranch !== targetBranch;

  return (
    <>
      <div className="flex flex-col gap-3">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t("pullRequest.titleLabel")}
          aria-label={t("pullRequest.titleLabel")}
          className="border-edge-2 bg-ink-950/60 text-bone placeholder:text-muted-2 focus:border-amber/40 h-9 w-full rounded-md border px-2.5 text-sm focus-visible:outline-none"
        />
        <MarkdownComposer
          value={description}
          onChange={setDescription}
          onSubmit={() => {}}
          placeholder={t("pullRequest.descriptionPlaceholder")}
          sendLabel={t("common.create")}
          defaultExpanded
          hideSubmit
          repoId={repoId}
          repoPath={repoPath ?? ""}
          hint={t("pullRequest.descriptionHint")}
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
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button onClick={() => createMutation.mutate()} disabled={!canSubmit || createMutation.isPending}>
          {createMutation.isPending ? t("common.creating") : t("common.create")}
        </Button>
      </div>
    </>
  );
}

/** 独立的新建 PR 页面：从顶栏「新建 → 新建 Pull Request」进入。 */
export function NewPullRequestPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repo = useRepoStore((state) => state.current);
  const [searchParams, setSearchParams] = useSearchParams();

  // 从 PR 详情跳过来时清掉 ?pr=，让新建页地址保持干净
  useEffect(() => {
    if (searchParams.has("pr")) setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  if (!repo) {
    return (
      <div className="mx-auto flex max-w-[520px] flex-col items-center gap-2 pt-[120px] text-center">
        <h1 className="font-display text-bone text-2xl font-medium tracking-tight">
          {t("pullRequest.noRepo")}
        </h1>
        <p className="text-muted-2 text-sm">{t("pullRequest.noRepoHint")}</p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <Link
        to={`/${repo.path}/pull-requests`}
        className="text-muted-2 hover:text-bone-2 text-xs transition-colors"
      >
        ← {t("common.back")}
      </Link>
      <header className="mb-[22px] mt-3">
        <h1 className="font-display text-bone text-[clamp(1.6rem,2.4vw,2.2rem)] font-medium tracking-[-0.028em] leading-tight">
          {t("pullRequest.newTitle")}
        </h1>
        <p className="text-muted-2 mt-2 text-xs">{t("pullRequest.newHint")}</p>
      </header>
      <section className="border-edge-2 bg-ink-850/50 max-w-[760px] rounded-[10px] border px-[17px] py-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
        <PullRequestForm
          repoId={repo.id}
          defaultBranch={repo.default_branch}
          onCancel={() => navigate(`/${repo.path}/pull-requests`)}
        />
      </section>
    </div>
  );
}

/** PR 列表空态里的入口，与顶栏入口指向同一个新路由。 */
export function NewPullRequestLink() {
  const { t } = useTranslation();
  const repoPath = useRepoStore((state) => state.current?.path ?? null);
  return (
    <Button asChild size="sm">
      <Link to={`${repoPath ? `/${repoPath}` : ""}/pull-requests/new`}>
        {t("pullRequest.newTitle")}
      </Link>
    </Button>
  );
}
