import { Check, ChevronDown, FolderGit2, LayoutGrid, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { RepositoriesDialog } from "@/components/layout/repositories-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRepoAddress } from "@/lib/repo-route";
import { useRepoStore } from "@/stores/repo-store";
import { cn } from "@/lib/utils";

/** 下拉里放的最近仓库数量。 */
const RECENT_SHOWN = 5;

/**
 * 顶栏的仓库切换器。
 *
 * 仓库是应用层上下文，切换入口常驻顶栏：不管侧栏折叠与否、当前停在哪个
 * 子页，都能一眼看到「在哪个仓库」。下拉只列最近访问的 5 个，全部仓库在
 * 弹窗里搜；切换保持当前子页。
 */
export function RepoSwitcher({ onCreateRepository }: { onCreateRepository: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repos = useRepoStore((state) => state.repos);
  const current = useRepoStore((state) => state.current);
  const recent = useRepoStore((state) => state.recent);
  const address = useRepoAddress();
  const [allOpen, setAllOpen] = useState(false);

  const segment = address?.segment ?? "code";

  // 当前仓库置顶（切回来一眼可见），其后按最近访问排序；同一仓库只留一条
  const recentItems = useMemo(() => {
    const byPath = new Map(repos.map((repo) => [repo.path, repo]));
    const visited = recent
      .map((path) => byPath.get(path))
      .filter((repo): repo is (typeof repos)[number] => repo !== undefined);
    const seen = new Set<string>();
    return [current, ...visited]
      .filter((repo): repo is (typeof repos)[number] => repo !== null && repo !== undefined)
      .filter((repo) => {
        if (seen.has(repo.id)) return false;
        seen.add(repo.id);
        return true;
      })
      .slice(0, RECENT_SHOWN);
  }, [current, recent, repos]);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("nav.switchRepository")}
            title={current?.path ?? t("nav.noRepositories")}
            className="border-edge-1 bg-ink-800/55 hover:border-edge-2 hover:bg-ink-800 text-muted flex h-8 max-w-[210px] shrink-0 items-center gap-2 rounded-md border px-2.5 text-xs transition-colors"
          >
            <FolderGit2 className="text-muted-2 size-[14px] shrink-0" aria-hidden="true" />
            <span className={cn("truncate font-mono", current ? "text-bone-2" : "text-muted-2")}>
              {current?.path ?? t("nav.noRepositories")}
            </span>
            <ChevronDown className="text-muted-2 size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[248px]">
          <DropdownMenuLabel className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
            {t("nav.recentRepositories")}
          </DropdownMenuLabel>
          {recentItems.length === 0 ? (
            <DropdownMenuItem disabled className="text-muted-2 text-xs">
              {t("nav.noRepositories")}
            </DropdownMenuItem>
          ) : (
            recentItems.map((repo) => (
              <DropdownMenuItem
                key={repo.id}
                className={cn("font-mono text-xs", repo.id === current?.id ? "text-bone" : "text-muted")}
                onSelect={() => navigate(`/${repo.path}/${segment}`)}
              >
                <span className="truncate">{repo.path}</span>
                {repo.id === current?.id ? (
                  <Check className="text-amber ml-auto size-[13px] shrink-0" aria-hidden="true" />
                ) : null}
              </DropdownMenuItem>
            ))
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setAllOpen(true)}>
            <LayoutGrid className="text-muted-2 size-[14px]" aria-hidden="true" />
            {t("nav.allRepositories")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onCreateRepository}>
            <Plus className="text-muted-2 size-[14px]" aria-hidden="true" />
            {t("nav.newRepository")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <RepositoriesDialog open={allOpen} onOpenChange={setAllOpen} />
    </>
  );
}
