import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";

import { Chip } from "@/components/kit/kit";
import { RepoTabs } from "@/components/layout/repo-tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BranchesSection } from "@/features/settings/components/branches-section";
import { DiscussionsSection } from "@/features/settings/components/discussions-section";
import { DangerSection } from "@/features/settings/components/danger-section";
import { IndexSection } from "@/features/settings/components/index-section";
import { LabelsSection } from "@/features/settings/components/labels-section";
import { MembersSection } from "@/features/settings/components/members-section";
import { RepoStatsRow } from "@/features/settings/components/repo-stats";
import { TagsSection } from "@/features/settings/components/tags-section";
import { WebhooksSection } from "@/features/settings/components/webhooks-section";
import { useTranslation } from "react-i18next";

import { api } from "@/lib/api/client";
import { useApiMutation } from "@/lib/api/hooks";
import { useRepoStore } from "@/stores/repo-store";
import { useUiStore } from "@/stores/ui-store";

/**
 * 仓库设置页。
 *
 * 只做能改的字段（名称 / 描述 / 可见性）：路径由 `owner/name` 决定，改名会牵动
 * 克隆地址与已有引用，交给后端冲突校验而不是在这里猜。保存后重拉仓库列表，
 * 侧栏与其它页面的仓库信息随之更新。
 *
 * 版面与其它仓库页一致：页头 + tab 栏占满整行，卡片在宽屏下分两列排布。
 * 这里是唯一一页卡片多且高度不一的仓库页，若收成一列窄容器，切进来时整页
 * 会突然居中变窄，与代码 / 提交页的位置对不上。
 */
export function RepositorySettingsPage() {
  const { t } = useTranslation();
  const setCrumbs = useUiStore((state) => state.setCrumbs);
  const repo = useRepoStore((state) => state.current);
  const loadRepos = useRepoStore((state) => state.load);
  const queryClient = useQueryClient();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isPublic, setIsPublic] = useState(false);

  // 切仓库时用新数据重填，避免把上一个仓库的字段带过来
  useEffect(() => {
    if (!repo) return;
    setName(repo.name);
    setDescription(repo.description ?? "");
    setIsPublic(repo.is_public);
    setCrumbs([{ label: repo.name }, { label: t("nav.settings") }]);
  }, [repo, setCrumbs, t]);

  const saveMutation = useApiMutation<
    { id: string },
    { name: string; description: string; is_public: boolean }
  >(
    async (input) => {
      const res = await api.PUT("/api/v1/repositories/{repo_id}", {
        params: { path: { repo_id: repo?.id ?? "" } },
        body: input,
      });
      if (res.error) {
        const detail = (res.error as { detail?: string }).detail;
        throw new Error(detail ?? t("settings.saveFailed"));
      }
      return res.data as { id: string };
    },
    {
      onSuccess: async () => {
        toast.success(t("settings.saved"));
        await loadRepos();
        void queryClient.invalidateQueries({ queryKey: ["repositories"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  if (!repo) {
    return (
      <div className="mx-auto w-full max-w-[1560px] px-[34px] pt-[30px]">
        <h1 className="font-display text-bone text-[clamp(1.7rem,2.6vw,2.3rem)] leading-none font-medium tracking-[-0.028em]">
          {t("settings.title")}
        </h1>
        <p className="text-muted-2 mt-4 text-sm">{t("settings.noRepo")}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1560px] px-[34px] pt-[30px] pb-20">
      <header className="border-edge-1 border-b pb-5">
        <div className="flex items-end justify-between gap-7">
          <div className="min-w-0">
            <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
              {repo.path}
            </p>
            <h1 className="font-display text-bone mt-[7px] text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
              {t("settings.title")}
            </h1>
            <p className="text-muted-2 mt-2 text-xs">
              {t("settings.pathHint", { path: repo.path })}
            </p>
          </div>
          <Link
            to="/code"
            className="text-muted-2 hover:text-amber-2 mb-0.5 flex-none text-xs transition-colors"
          >
            {t("settings.backToCode")}
          </Link>
        </div>
      </header>

      <RepoTabs />

      {/* 宽屏两列：卡片高低不一，交给多列布局按内容自动配平，避免右侧长左
          侧短时留下大片空白。窄屏自动退回单列。 */}
      <div className="mt-5 gap-4 xl:columns-2">
        <div className="mb-4 break-inside-avoid">
          <section className="border-edge-2 bg-ink-900/50 flex flex-col gap-4 rounded-[12px] border p-5">
            <div>
              <h2 className="text-bone text-base font-semibold">{t("settings.general")}</h2>
              <p className="text-muted-2 mt-1 text-xs">{t("settings.generalHint")}</p>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
                {t("settings.name")}
              </span>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-label={t("settings.name")}
                placeholder={t("settings.name")}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
                {t("settings.description")}
              </span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                aria-label={t("settings.description")}
                rows={3}
                placeholder={t("settings.description")}
                className="border-edge-2 bg-ink-950/60 text-bone placeholder:text-muted-2 focus:border-amber/40 min-h-[70px] w-full resize-none rounded-md border px-2.5 py-2 text-sm transition-colors focus-visible:outline-none"
              />
            </label>

            <div className="flex items-center gap-2">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
                {t("settings.visibility")}
              </span>
              <Chip active={isPublic} onClick={() => setIsPublic(true)}>
                {t("repository.public")}
              </Chip>
              <Chip active={!isPublic} onClick={() => setIsPublic(false)}>
                {t("repository.private")}
              </Chip>
            </div>

            <div className="border-edge-1 flex items-center gap-2 border-t pt-4">
              <Button
                size="sm"
                onClick={() =>
                  saveMutation.mutate({
                    name: name.trim(),
                    description: description.trim(),
                    is_public: isPublic,
                  })
                }
                disabled={!name.trim() || saveMutation.isPending}
              >
                {saveMutation.isPending ? t("common.saving") : t("common.save")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setName(repo.name);
                  setDescription(repo.description ?? "");
                  setIsPublic(repo.is_public);
                }}
              >
                {t("settings.reset")}
              </Button>
            </div>
          </section>
        </div>

        <div className="mb-4 break-inside-avoid">
          <RepoStatsRow repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <MembersSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <LabelsSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <TagsSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <BranchesSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <IndexSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <DiscussionsSection repoId={repo.id} />
        </div>
        <div className="mb-4 break-inside-avoid">
          <WebhooksSection repoId={repo.id} />
        </div>
      </div>

      {/* 危险操作独占整行，不和常规设置在流式列里抢位置 */}
      <div className="mt-4">
        <DangerSection repoId={repo.id} repoName={repo.name} />
      </div>
    </div>
  );
}
