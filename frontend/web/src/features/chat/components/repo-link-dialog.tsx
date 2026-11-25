import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";

import { mergeLineRanges, type LineRange } from "../lib/composer-markdown";

interface TreeEntry {
  path: string;
  type: "tree" | "blob";
}

interface TreeResponse {
  entries: TreeEntry[];
  truncated?: boolean;
}

interface BlobResponse {
  content: string;
  is_binary: boolean;
  size?: number;
}

/** 一次最多列出多少个文件，避免大仓库把对话框撑爆。 */
const FILE_LIMIT = 200;
/** 超过该大小不在对话框里铺代码行，仍可插入文件链接。 */
const MAX_VIEW_BYTES = 512 * 1024;

/**
 * 从当前仓库挑文件插入 Markdown 链接。
 *
 * 文件清单与正文分别走代码页同款 recursive /tree 与 /blob；行区间由鼠标
 * 拖拽在对话框里选，不在聊天侧另造一套文件数据源。
 */
export function RepoLinkDialog({
  open,
  onOpenChange,
  repoId,
  withLine,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoId?: string;
  withLine: boolean;
  onPick: (filePath: string, ranges?: LineRange[]) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [path, setPath] = useState<string | null>(null);
  const [ranges, setRanges] = useState<LineRange[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const treeQuery = useApiQuery<TreeResponse>({
    queryKey: ["chat", "repo-files", repoId ?? ""],
    enabled: open && Boolean(repoId),
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/tree", {
        params: { path: { repo_id: repoId! }, query: { recursive: true } },
      });
      return (res.data ?? { entries: [] }) as TreeResponse;
    },
  });

  const blobQuery = useApiQuery<BlobResponse>({
    queryKey: ["chat", "repo-blob", repoId ?? "", path ?? ""],
    enabled: open && withLine && Boolean(repoId) && Boolean(path),
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/blob", {
        params: { path: { repo_id: repoId! }, query: { path: path!, ref: "HEAD" } },
      });
      return (res.data ?? { content: "", is_binary: false }) as BlobResponse;
    },
  });

  const files = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (treeQuery.data?.entries ?? [])
      .filter((entry) => entry.type === "blob")
      .filter((entry) => !q || entry.path.toLowerCase().includes(q))
      .slice(0, FILE_LIMIT);
  }, [treeQuery.data, query]);

  const lines = useMemo(() => {
    const blob = blobQuery.data;
    if (!blob || blob.is_binary || (blob.size ?? 0) > MAX_VIEW_BYTES) return [];
    const parts = blob.content.replace(/\r\n/g, "\n").split("\n");
    if (parts[parts.length - 1] === "") parts.pop();
    return parts;
  }, [blobQuery.data]);

  const blobUnavailable =
    withLine &&
    Boolean(path) &&
    Boolean(blobQuery.data) &&
    (blobQuery.data!.is_binary || (blobQuery.data!.size ?? 0) > MAX_VIEW_BYTES);

  /** 一次拖拽/点击追加一个区间；同一文件的区间在对话框打开期间保留。 */
  const beginSelection = (line: number, extendLast: boolean) => {
    if (extendLast && ranges.length > 0) {
      const last = ranges[ranges.length - 1]!;
      setRanges((prev) => [
        ...prev.slice(0, -1),
        { start: Math.min(last.start, line), end: Math.max(last.end, line) },
      ]);
      setAnchor(null);
      setDragIndex(null);
      return;
    }
    const index = ranges.length;
    setRanges((prev) => [...prev, { start: line, end: line }]);
    setAnchor(line);
    setDragIndex(index);
  };

  const extendSelection = (line: number) => {
    if (anchor === null || dragIndex === null) return;
    const next = { start: Math.min(anchor, line), end: Math.max(anchor, line) };
    setRanges((prev) => prev.map((range, index) => (index === dragIndex ? next : range)));
  };

  // 鼠标可能在弹窗外松开，监听 window 才能可靠结束拖拽
  useEffect(() => {
    if (anchor === null) return;
    const stop = () => {
      setAnchor(null);
      setDragIndex(null);
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, [anchor]);

  const close = (nextOpen: boolean) => {
    if (!nextOpen) {
      setQuery("");
      setPath(null);
      setRanges([]);
      setAnchor(null);
      setDragIndex(null);
    }
    onOpenChange(nextOpen);
  };

  const pickFile = (nextPath: string) => {
    // 行号属于文件：换文件必须清掉旧选中，否则会把 A 的行号写到 B 的链接上
    setPath(nextPath);
    setRanges([]);
    setAnchor(null);
    setDragIndex(null);
  };

  const confirm = () => {
    if (!path || (withLine && ranges.length === 0)) return;
    onPick(path, withLine ? mergeLineRanges(ranges) : undefined);
    close(false);
  };

  const selectedLabel = mergeLineRanges(ranges)
    .map((range) => (range.start === range.end ? `:${range.start}` : `:${range.start}-${range.end}`))
    .join(", ");

  const filePane = (
    <>
      <div className="border-edge-1 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5">
        <Search className="text-faint size-[13px] shrink-0" aria-hidden="true" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("chat.fileLinkSearch")}
          placeholder={t("chat.fileLinkSearch")}
          className="text-bone placeholder:text-muted-2 w-full bg-transparent text-xs focus-visible:outline-none"
        />
      </div>
      <ul
        className={cn(
          "border-edge-1 overflow-auto rounded-md border py-1",
          withLine ? "min-h-[120px] flex-1" : "max-h-[280px] min-h-[80px]",
        )}
      >
        {treeQuery.isLoading ? (
          <li className="text-muted-2 px-3 py-3 text-xs">{t("chat.fileLinkLoading")}</li>
        ) : files.length === 0 ? (
          <li className="text-muted-2 px-3 py-3 text-xs">{t("chat.fileLinkEmpty")}</li>
        ) : (
          files.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                onClick={() => pickFile(entry.path)}
                className={cn(
                  "hover:bg-bone/5 w-full truncate px-3 py-1.5 text-left font-mono text-xs transition-colors",
                  path === entry.path ? "bg-bone/10 text-bone" : "text-bone-2",
                )}
              >
                {entry.path}
              </button>
            </li>
          ))
        )}
      </ul>
      {(treeQuery.data?.truncated || files.length >= FILE_LIMIT) && (
        <p className="text-faint text-2xs">{t("chat.fileLinkTruncated")}</p>
      )}
    </>
  );

  const codePane = withLine ? (
    <div className="flex min-h-0 flex-col gap-2">
      {!path ? (
        <p className="text-muted-2 text-xs">{t("chat.lineLinkPickFile")}</p>
      ) : (
        <>
          <p className="text-muted-2 text-2xs">{t("chat.lineLinkDragHint")}</p>
          {blobQuery.isLoading ? (
            <p className="text-muted-2 text-xs">{t("chat.fileLinkLoading")}</p>
          ) : blobUnavailable ? (
            <p className="text-muted-2 text-xs">{t("chat.lineLinkUnavailable")}</p>
          ) : (
            <div
              className="border-edge-1 bg-ink-950 min-h-0 flex-1 select-none overflow-auto rounded-md border py-1 font-mono text-2xs"
              onDragStart={(event) => event.preventDefault()}
            >
              {lines.map((content, index) => {
                const line = index + 1;
                const selected = ranges.some(
                  (range) => line >= range.start && line <= range.end,
                );
                return (
                  <div
                    key={line}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      beginSelection(line, event.shiftKey);
                    }}
                    onMouseEnter={() => extendSelection(line)}
                    className={cn(
                      "flex cursor-pointer hover:bg-bone/5",
                      selected && "bg-amber/10",
                    )}
                  >
                    <span className="text-faint w-10 shrink-0 pr-2 text-right">{line}</span>
                    <span className="text-bone-2 whitespace-pre">{content || " "}</span>
                  </div>
                );
              })}
            </div>
          )}
          {ranges.length > 0 ? (
            <div className="text-muted-2 flex items-center gap-2 text-2xs">
              <span>
                {t("chat.lineLinkSelected")} {selectedLabel}
              </span>
              <button
                type="button"
                onClick={() => {
                  setRanges([]);
                  setAnchor(null);
                  setDragIndex(null);
                }}
                className="hover:text-bone underline underline-offset-2"
              >
                {t("chat.lineLinkClear")}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className={
          withLine
            ? "max-w-3xl w-[min(92vw,768px)] max-h-[85vh] overflow-hidden"
            : "max-w-xl w-[min(92vw,576px)]"
        }
      >
        <DialogHeader>
          <DialogTitle>{t(withLine ? "chat.lineLinkTitle" : "chat.fileLinkTitle")}</DialogTitle>
          <DialogDescription>
            {t(withLine ? "chat.lineLinkHint" : "chat.fileLinkHint")}
          </DialogDescription>
        </DialogHeader>
        {withLine ? (
          <div className="grid h-[min(60vh,420px)] grid-cols-1 gap-3 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col gap-2">{filePane}</div>
            {codePane}
          </div>
        ) : (
          <div className="flex flex-col gap-2">{filePane}</div>
        )}
        <DialogFooter>
          <button
            type="button"
            onClick={() => close(false)}
            className="border-edge-2 text-bone-2 hover:text-bone rounded-md border px-3 py-1.5 text-xs transition-colors"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!path || (withLine && ranges.length === 0)}
            onClick={confirm}
            className="bg-amber text-ink-1000 hover:bg-amber-2 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {t("common.confirm")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
