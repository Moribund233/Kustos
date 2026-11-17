import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";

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
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { toApiError } from "@kustos/api";
import { useDebouncedValue } from "@/lib/use-debounced-value";

/** 单条代码命中：`file` 为仓库内相对路径，`line` 是 1 起行号。 */
interface CodeHit {
  file: string;
  line: number;
  content: string;
}

interface SearchResponse {
  query: string;
  results?: CodeHit[];
  total_count?: number;
  truncated?: boolean;
  source?: string;
  semantic_used?: boolean;
}

/** 检索最小长度：单字符在块级索引上没有意义，只会白跑一次全扫。 */
const MIN_QUERY_LENGTH = 2;

/**
 * 仓库内代码搜索。
 *
 * 走单仓 `/{repo_id}/search`（块级索引，默认分支 HEAD；非默认 ref 会退化成
 * 现场 Git tree 扫描，此时 `source=git_tree`）。结果点击后由调用方跳到
 * 对应文件的 `?line=` 深链。
 */
export function CodeSearchDialog({
  repoId,
  branch,
  open,
  onOpenChange,
  onOpenFile,
}: {
  repoId: string;
  /** 当前浏览的分支；同步给检索，避免「看到 main 却搜默认分支」的落差。 */
  branch: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFile: (path: string, line: number) => void;
}) {
  const { t } = useTranslation();
  const [keyword, setKeyword] = useState("");
  const trimmed = keyword.trim();
  const query = useDebouncedValue(trimmed, 300);
  const enabled = open && !!repoId && query.length >= MIN_QUERY_LENGTH;

  const searchQuery = useApiQuery<SearchResponse>({
    queryKey: ["code-search", repoId, branch, query],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/search", {
        params: { path: { repo_id: repoId }, query: { q: query, ref: branch || undefined } },
      });
      if (!res.data) throw toApiError(res.error, res.response.status, t("code.searchFailed"));
      return res.data as unknown as SearchResponse;
    },
  });

  // 同一文件的多条命中归到一组：结果列表按文件读，比逐行平铺更好扫
  const groups = useMemo(() => {
    const map = new Map<string, CodeHit[]>();
    for (const hit of searchQuery.data?.results ?? []) {
      const bucket = map.get(hit.file);
      if (bucket) bucket.push(hit);
      else map.set(hit.file, [hit]);
    }
    return [...map.entries()];
  }, [searchQuery.data]);

  const truncated = searchQuery.data?.truncated ?? false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[720px]">
        <DialogHeader>
          <DialogTitle>{t("code.searchTitle")}</DialogTitle>
          <DialogDescription>{t("code.searchHint")}</DialogDescription>
        </DialogHeader>

        <div className="border-edge-2 bg-ink-950/60 focus-within:border-amber/40 flex h-9 items-center gap-2 rounded-md border px-2.5 transition-colors">
          <Search className="text-muted-2 size-3.5" aria-hidden="true" />
          <input
            autoFocus
            type="text"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={t("code.searchPlaceholder")}
            aria-label={t("code.searchAria")}
            autoComplete="off"
            className="text-bone min-w-0 flex-1 bg-transparent text-sm focus-visible:outline-none placeholder:text-muted-2"
          />
        </div>

        <div className="max-h-[52vh] min-h-[180px] overflow-auto">
          {query.length < MIN_QUERY_LENGTH ? (
            <p className="text-muted-2 px-1 py-3 text-xs">{t("code.searchTooShort")}</p>
          ) : searchQuery.isPending ? (
            <SkeletonRows rows={5} className="py-2" />
          ) : searchQuery.error ? (
            <div role="alert" className="flex flex-col items-start gap-2 px-1 py-3">
              <p className="text-muted-2 text-xs">
                {searchQuery.error instanceof Error ? searchQuery.error.message : t("code.searchFailed")}
              </p>
              <Button variant="ghost" onClick={() => void searchQuery.refetch()}>
                {t("code.searchRetry")}
              </Button>
            </div>
          ) : groups.length === 0 ? (
            <p className="text-muted-2 px-1 py-3 text-xs">{t("code.searchNoResults")}</p>
          ) : (
            <div className="flex flex-col gap-3">
              {groups.map(([file, hits]) => (
                <section key={file}>
                  <h3 className="text-muted-2 mb-1 truncate font-mono text-2xs">{file}</h3>
                  <ul className="border-edge-1 overflow-hidden rounded-md border">
                    {hits.map((hit) => (
                      <li key={`${file}-${hit.line}`}>
                        <button
                          type="button"
                          onClick={() => onOpenFile(hit.file, hit.line)}
                          className="border-edge-1 hover:bg-ink-800/50 flex w-full items-baseline gap-2 border-b px-2.5 py-1.5 text-left transition-colors last:border-b-0"
                        >
                          <span className="text-faint flex-none font-mono text-2xs">L{hit.line}</span>
                          <span className="text-bone-2 truncate font-mono text-xs">{hit.content.trim()}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="items-center justify-between gap-3">
          <p className="text-faint mr-auto text-2xs">
            {enabled && searchQuery.data ? (
              <>
                {t("code.searchTotal", { count: searchQuery.data.total_count ?? 0 })}
                {truncated ? ` · ${t("code.truncated")}` : ""}
                {searchQuery.data.source === "git_tree" ? ` · ${t("code.searchRefScan")}` : ""}
              </>
            ) : null}
          </p>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
