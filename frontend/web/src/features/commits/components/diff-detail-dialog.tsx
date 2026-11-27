import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Menu } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DiffViewer, type DiffPayload } from "@/components/editor/diff-viewer";
import { diffFilePath } from "@/components/editor/diff-types";
import { SkeletonCodeLines } from "@/components/kit/skeletons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface DiffDetailDialogProps {
  title: ReactNode;
  description?: ReactNode;
  /** 完整提交信息；有正文时在标题右侧给出展开入口。 */
  message?: string;
  payload: DiffPayload | null;
  loading?: boolean;
  error?: string;
  onClose: () => void;
}

/**
 * diff 详情弹窗：左栏选文件、右栏看该文件的改动。
 *
 * 文件列表与概览页 README 目录同构：多于一个文件才出现，可收起，选中项用琥珀色标记；
 * 窄屏时列表压到顶部，避免挤掉右侧的 diff 正文。右侧只显示所选文件，不再折叠。
 */
export function DiffDetailDialog({
  title,
  description,
  message,
  payload,
  loading = false,
  error,
  onClose,
}: DiffDetailDialogProps) {
  const { t } = useTranslation();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(true);
  const [messageOpen, setMessageOpen] = useState(false);
  const body = message ? message.split("\n").slice(1).join("\n").trim() : "";
  const files = payload?.files ?? [];
  const selected = files.find((file) => diffFilePath(file) === selectedPath) ?? files[0] ?? null;

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-[1100px]">
        <DialogHeader className="pr-8">
          <div className="flex items-start gap-1.5">
            <DialogTitle className="min-w-0 flex-1">{title}</DialogTitle>
            {body ? (
              <button
                type="button"
                onClick={() => setMessageOpen((open) => !open)}
                aria-expanded={messageOpen}
                aria-label={t(messageOpen ? "commits.messageCollapse" : "commits.messageExpand")}
                className="text-muted-2 hover:text-bone mt-0.5 shrink-0 rounded p-0.5"
              >
                {messageOpen ? (
                  <ChevronUp className="size-4" />
                ) : (
                  <ChevronDown className="size-4" />
                )}
              </button>
            ) : null}
          </div>
          {messageOpen && body ? (
            <pre className="text-bone-2 mt-2 max-h-40 overflow-auto font-sans text-base leading-relaxed whitespace-pre-wrap">
              {body}
            </pre>
          ) : null}
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className="border-edge-1 flex h-[62vh] min-h-[300px] flex-col overflow-hidden rounded-md border">
          <div className="border-edge-1 grid shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-center gap-2 border-b px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {files.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setFilesOpen((open) => !open)}
                  aria-label={t(
                    filesOpen ? "commits.diffFilesCollapse" : "commits.diffFilesExpand",
                  )}
                  className="text-muted-2 hover:bg-ink-750/50 hover:text-bone grid size-6 shrink-0 place-items-center rounded-md"
                >
                  <Menu className="size-3.5" aria-hidden="true" />
                </button>
              ) : null}
              <span className="text-muted-2 truncate text-xs">
                {t("commits.files", { count: files.length })}
              </span>
            </div>
            <span
              className="text-bone min-w-0 truncate text-center font-mono text-sm"
              title={selected ? diffFilePath(selected) : undefined}
            >
              {selected ? diffFilePath(selected) : ""}
            </span>
            <span className="text-faint min-w-0 truncate text-right font-mono text-xs">
              <span className="text-sage">+{selected?.additions ?? 0}</span>{" "}
              <span className="text-rose">−{selected?.deletions ?? 0}</span>
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {filesOpen && files.length > 1 ? (
              <aside className="border-edge-1 bg-ink-950/30 flex max-h-[9rem] shrink-0 flex-col border-b sm:max-h-none sm:w-[210px] sm:border-r sm:border-b-0">
                <nav className="min-h-0 flex-1 overflow-auto px-1.5 py-2">
                  {files.map((file) => {
                    const path = diffFilePath(file);
                    return (
                      <button
                        key={`${file.old_path}-${file.new_path}`}
                        type="button"
                        title={path}
                        onClick={() => setSelectedPath(path)}
                        className={cn(
                          "hover:text-bone flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs transition-colors",
                          selected === file && "bg-amber/10 text-amber",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate font-mono">{path}</span>
                        <span className="text-faint text-2xs shrink-0 font-mono">
                          <span className="text-sage">+{file.additions}</span>{" "}
                          <span className="text-rose">−{file.deletions}</span>
                        </span>
                      </button>
                    );
                  })}
                </nav>
              </aside>
            ) : null}
            <div className="min-h-0 flex-1 overflow-auto">
              {loading ? (
                <SkeletonCodeLines lines={8} className="p-3" />
              ) : error ? (
                <p className="text-rose p-3 text-xs">{error}</p>
              ) : payload ? (
                <DiffViewer
                  payload={{ ...payload, files: selected ? [selected] : [] }}
                  collapsible={false}
                />
              ) : null}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
