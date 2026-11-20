import { Check, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatRelative } from "@/lib/datetime/format";
import { useRepoAddress } from "@/lib/repo-route";
import { useRepoStore } from "@/stores/repo-store";
import { cn } from "@/lib/utils";

/**
 * 全部仓库弹窗。
 *
 * 顶栏切换器只放最近几个仓库；要看全部时在这里展开，带搜索。切换落在
 * 当前地址的同一个子页上（停在代码页就换仓库的代码页），与侧栏、命令
 * 面板的切换行为一致。
 */
export function RepositoriesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repos = useRepoStore((state) => state.repos);
  const current = useRepoStore((state) => state.current);
  const address = useRepoAddress();
  const segment = address?.segment ?? "code";
  const [query, setQuery] = useState("");

  // 每次关闭后清空，下次打开从完整列表开始
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return repos;
    return repos.filter(
      (repo) =>
        repo.path.toLowerCase().includes(keyword) ||
        repo.name.toLowerCase().includes(keyword) ||
        (repo.description ?? "").toLowerCase().includes(keyword),
    );
  }, [query, repos]);

  const openRepo = (path: string) => {
    onOpenChange(false);
    navigate(`/${path}/${segment}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[520px] gap-0 p-0">
        <DialogHeader className="border-edge-1 border-b px-5 pt-4 pb-3">
          <DialogTitle>{t("nav.allRepositories")}</DialogTitle>
          <DialogDescription>{t("repository.switchHint")}</DialogDescription>
        </DialogHeader>

        <div className="px-4 pt-3 pb-2">
          <div className="relative">
            <Search
              className="text-muted-2 pointer-events-none absolute top-1/2 left-2.5 size-[14px] -translate-y-1/2"
              aria-hidden="true"
            />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && filtered[0]) openRepo(filtered[0].path);
              }}
              placeholder={t("nav.searchRepositories")}
              aria-label={t("nav.searchRepositories")}
              className="pl-8"
            />
          </div>
        </div>

        <div className="flex max-h-[336px] flex-col gap-0.5 overflow-y-auto px-2 pb-3">
          {filtered.length === 0 ? (
            <p className="text-muted-2 px-3 py-9 text-center text-xs">
              {repos.length === 0 ? t("nav.noRepositories") : t("command.noResults")}
            </p>
          ) : (
            filtered.map((repo) => {
              const active = repo.id === current?.id;
              return (
                <button
                  key={repo.id}
                  type="button"
                  onClick={() => openRepo(repo.path)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-ink-750/55",
                    active && "bg-ink-750/40",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="text-bone-2 block truncate font-mono text-xs">{repo.path}</span>
                    <span className="text-faint mt-0.5 block truncate text-2xs leading-snug">
                      {repo.description || t("nav.pushed", { time: formatRelative(repo.updated_at) })}
                    </span>
                  </span>
                  {active ? <Check className="text-amber size-[14px] shrink-0" aria-hidden="true" /> : null}
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
