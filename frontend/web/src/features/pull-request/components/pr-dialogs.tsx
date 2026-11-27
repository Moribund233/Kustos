import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { MarkdownComposer } from "@/components/editor/markdown-composer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api/client";
import { useApiMutation } from "@/lib/api/hooks";
import { isHashNumber, shortHash } from "@/lib/hash";
import { Markdown } from "@/lib/markdown/markdown";

import type { PrComment, PrDetail, PrLabel, PrListItem } from "../lib/types";

interface OpenProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 后端错误信封 → toast 文案。 */
function detailOf(error: unknown, fallback: string): string {
  return (error as { detail?: string } | null)?.detail || fallback;
}

/** 在仓库的 PR 列表里切换当前查看详情。 */
export function SwitchPullRequestDialog({
  open,
  onOpenChange,
  items,
  current,
  onPick,
}: OpenProps & {
  items: PrListItem[];
  current: string | null;
  onPick: (number: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("pullRequest.switchPr")}</DialogTitle>
          <DialogDescription>{t("pullRequest.switchHint")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[360px] overflow-y-auto">
          {items.length === 0 ? (
            <p className="text-faint py-4 text-center text-xs">{t("pullRequest.noPrsToSwitch")}</p>
          ) : (
            items.map((item) => (
              <button
                key={item.pr_number}
                type="button"
                onClick={() => {
                  onPick(item.pr_number);
                  onOpenChange(false);
                }}
                className="border-edge-1 flex w-full items-center gap-2 border-b py-2.5 text-left last:border-b-0"
              >
                <span className="text-muted-2 font-mono text-xs" title={item.pr_number}>#{shortHash(item.pr_number)}</span>
                <span className="text-bone-2 min-w-0 flex-1 truncate text-xs">{item.title}</span>
                {item.pr_number === current ? (
                  <span className="text-amber-2 flex-none text-2xs">✓</span>
                ) : (
                  <span className="text-faint flex-none text-2xs">{item.status}</span>
                )}
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 编辑 PR 标题与描述；描述走与 Issue 相同的 Markdown 编辑器。 */
export function EditPullRequestDialog({
  open,
  onOpenChange,
  repoId,
  repoPath,
  pr,
  labels,
  onSaved,
}: OpenProps & {
  repoId: string;
  repoPath: string;
  pr: PrDetail;
  labels: PrLabel[];
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setTitle(pr.title);
    setDescription(pr.description ?? "");
    setSelectedLabels(labels.filter((label) => pr.labels?.some((own) => own.id === label.id)).map((label) => label.id));
  }, [open, pr, labels]);

  const mutation = useApiMutation<unknown, void>(
    async () => {
      const path = { repo_id: repoId, pr_number: pr.pr_number };
      const res = await api.PATCH("/api/v1/repositories/{repo_id}/pull-requests/{pr_number}", {
        params: { path },
        body: { title: title.trim(), description: description.trim() || null },
      });
      if (res.error) throw new Error(detailOf(res.error, t("pullRequest.updateFailed")));

      const previous = new Set((pr.labels ?? []).map((label) => label.id));
      const next = new Set(selectedLabels);
      for (const labelId of next) {
        if (previous.has(labelId)) continue;
        const added = await api.POST(
          "/api/v1/repositories/{repo_id}/pull-requests/{pr_number}/labels/{label_id}",
          { params: { path: { ...path, label_id: labelId } } },
        );
        if (added.error) throw new Error(detailOf(added.error, t("pullRequest.updateFailed")));
      }
      for (const labelId of previous) {
        if (next.has(labelId)) continue;
        const removed = await api.DELETE(
          "/api/v1/repositories/{repo_id}/pull-requests/{pr_number}/labels/{label_id}",
          { params: { path: { ...path, label_id: labelId } } },
        );
        if (removed.error) throw new Error(detailOf(removed.error, t("pullRequest.updateFailed")));
      }
      return res.data;
    },
    {
      onSuccess: () => {
        toast.success(t("pullRequest.updatedToast"));
        onSaved();
        onOpenChange(false);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("pullRequest.editTitle", { number: shortHash(pr.pr_number) })}</DialogTitle>
          <DialogDescription>{t("pullRequest.editHint")}</DialogDescription>
        </DialogHeader>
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
            onSubmit={() => mutation.mutate()}
            placeholder={t("pullRequest.descriptionPlaceholder")}
            sendLabel={t("common.save")}
            defaultExpanded
            hideSubmit
            repoId={repoId}
            repoPath={repoPath}
            hint={t("pullRequest.descriptionHint")}
          />
          {labels.length ? (
            <div className="flex flex-wrap items-center gap-1" aria-label={t("pullRequest.labels")}>
              <span className="text-faint mr-1 text-2xs font-semibold tracking-[0.12em] uppercase">
                {t("pullRequest.labels")}
              </span>
              {labels.map((label) => {
                const active = selectedLabels.includes(label.id);
                return (
                  <button
                    key={label.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setSelectedLabels((prev) =>
                        prev.includes(label.id) ? prev.filter((id) => id !== label.id) : [...prev, label.id],
                      )
                    }
                    className={
                      "inline-flex h-[19px] items-center rounded-full border px-1.5 text-2xs transition-colors " +
                      (active
                        ? "border-amber/30 bg-amber/10 text-amber-2"
                        : "border-edge-2 text-muted-2 hover:text-bone-2")
                    }
                  >
                    {label.name}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!title.trim() || mutation.isPending}>
            {mutation.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 行内讨论：点击 diff 行后展示该行已有评论并追加新评论。 */
export function LineCommentDialog({
  anchor,
  onOpenChange,
  comments,
  repoId,
  repoPath,
  prNumber,
  onPosted,
}: {
  anchor: { filePath: string; lineNumber: number } | null;
  onOpenChange: (open: boolean) => void;
  comments: PrComment[];
  repoId: string;
  repoPath: string;
  prNumber: string;
  onPosted: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);

  useEffect(() => {
    if (!anchor) {
      setDraft("");
      setReplyTo(null);
    }
  }, [anchor]);

  const mutation = useApiMutation<unknown, void>(
    async () => {
      if (!anchor) throw new Error(t("pullRequest.missingPr"));
      const res = await api.POST("/api/v1/repositories/{repo_id}/pull-requests/{pr_number}/comments", {
        params: { path: { repo_id: repoId, pr_number: prNumber } },
        body: {
          content: draft.trim(),
          file_path: anchor.filePath,
          line_number: anchor.lineNumber,
          parent_id: replyTo,
        },
      });
      if (res.error) throw new Error(detailOf(res.error, t("pullRequest.commentFailed")));
      return res.data;
    },
    {
      onSuccess: () => {
        toast.success(t("pullRequest.commentPublished"));
        setDraft("");
        setReplyTo(null);
        onPosted();
        onOpenChange(false);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  return (
    <Dialog open={!!anchor} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="font-mono text-sm">
            {anchor ? `${anchor.filePath}:${anchor.lineNumber}` : ""}
          </DialogTitle>
          <DialogDescription>{t("pullRequest.lineCommentHint")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[280px] overflow-y-auto">
          {comments.length ? (
            comments.map((comment) => (
              <article key={comment.id} className="border-edge-1 border-b py-2.5 first:pt-0 last:border-b-0">
                <p className="text-muted-2 text-2xs">
                  {comment.author?.full_name || comment.author?.username || t("pullRequest.unknownUser")}
                </p>
                <Markdown content={comment.content} className="text-bone-2 mt-1 text-xs" />
                <button
                  type="button"
                  onClick={() => setReplyTo(comment.id)}
                  className="text-amber-2 hover:text-amber mt-1 text-2xs transition-colors"
                >
                  {t("pullRequest.reply")}
                </button>
              </article>
            ))
          ) : (
            <p className="text-faint py-3 text-xs">{t("pullRequest.noLineComments")}</p>
          )}
        </div>
        <MarkdownComposer
          value={draft}
          onChange={setDraft}
          onSubmit={() => mutation.mutate()}
          placeholder={t("pullRequest.commentPlaceholder")}
          sendLabel={t("pullRequest.publishComment")}
          defaultExpanded
          hideSubmit
          repoId={repoId}
          repoPath={repoPath}
        >
          {replyTo ? (
            <div className="border-edge-1 bg-ink-900 mb-1.5 flex items-center gap-2 rounded-md border px-2 py-1">
              <span className="text-amber-2 flex-1 text-2xs">
                {t("pullRequest.replyingTo", { author: t("pullRequest.comment") })}
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                aria-label={t("pullRequest.cancelReply")}
                className="text-muted-2 hover:text-bone-2 text-2xs"
              >
                {t("pullRequest.cancelReply")}
              </button>
            </div>
          ) : null}
        </MarkdownComposer>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!draft.trim() || mutation.isPending}>
            {mutation.isPending ? t("pullRequest.publishing") : t("pullRequest.publishComment")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 手动关联同仓库 Issue（描述里写 Fixes #N 时后端会自动关联）。 */
export function LinkIssueDialog({
  open,
  onOpenChange,
  repoId,
  prNumber,
  onLinked,
}: OpenProps & {
  repoId: string;
  prNumber: string;
  onLinked: () => void;
}) {
  const { t } = useTranslation();
  const [number, setNumber] = useState("");

  useEffect(() => {
    if (!open) setNumber("");
  }, [open]);

  const issueNumber = number.trim().toLowerCase();
  const valid = isHashNumber(issueNumber);

  const mutation = useApiMutation<unknown, void>(
    async () => {
      const res = await api.POST("/api/v1/repositories/{repo_id}/pull-requests/{pr_number}/issues", {
        params: { path: { repo_id: repoId, pr_number: prNumber } },
        body: { issue_number: issueNumber, closes_on_merge: true },
      });
      if (res.error) throw new Error(detailOf(res.error, t("pullRequest.linkFailed")));
      return res.data;
    },
    {
      onSuccess: () => {
        toast.success(t("pullRequest.linkedToast"));
        onLinked();
        onOpenChange(false);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{t("pullRequest.linkIssue")}</DialogTitle>
          <DialogDescription>{t("pullRequest.linkIssueInfo")}</DialogDescription>
        </DialogHeader>
        <input
          type="text"
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          placeholder="#a1b2c3d4"
          aria-label={t("pullRequest.issueNumber")}
          className="border-edge-2 bg-ink-950/60 text-bone placeholder:text-muted-2 focus:border-amber/40 h-9 w-full rounded-md border px-2.5 text-sm focus-visible:outline-none"
        />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!valid || mutation.isPending}>
            {mutation.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
