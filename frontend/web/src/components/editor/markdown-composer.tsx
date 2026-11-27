import {
  Bold,
  Code2,
  Eye,
  FileText,
  Italic,
  ListOrdered,
  Maximize2,
  Minimize2,
  Paperclip,
  Send,
  Smile,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { EmojiPicker } from "@/components/editor/emoji-picker";
import { RepoLinkDialog } from "@/components/editor/repo-link-dialog";
import {
  numberLines,
  repoFileMarkdown,
  repoLinesMarkdown,
  wrapSelection,
  type ComposerEdit,
} from "@/lib/markdown/composer-edit";
import { Markdown } from "@/lib/markdown/markdown";
import { cn } from "@/lib/utils";

/** 工具栏按钮：默认四个格式化按钮之外，可按需追加。 */
export interface ComposerTool {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}

export interface MarkdownComposerProps {
  value: string;
  onChange: (next: string, caret?: number) => void;
  onSubmit: () => void;
  placeholder: string;
  sendLabel: string;
  disabled?: boolean;
  /** 底部操作提示；默认按当前展开态给出「Enter 发送 / 换行」。 */
  hint?: string;
  /** 预览时把 @提及渲染成胶囊（聊天消息用）。 */
  mentions?: boolean;
  /** 当前仓库：提供后展开态出现代码行/文件链接工具。 */
  repoId?: string;
  repoPath?: string;
  /** 上传附件并返回插入正文的 Markdown 片段；失败返回 null。 */
  onAttach?: (file: File) => Promise<string | null>;
  /** 追加到底部操作栏的节点；聊天用来放 @ 按钮。 */
  bottomTools?: ReactNode;
  /** 表单内叠加层：回复条、@ 面板等。 */
  children?: ReactNode;
  /** 是否显示内置表情按钮。默认开启。 */
  emoji?: boolean;
  /** 表单已有外部提交按钮时隐藏内置发送按钮，仍保留工具栏与预览。 */
  hideSubmit?: boolean;
  /** 展开态是否也用 Enter 发送。默认仅收起态 Enter 发送。 */
  enterToSend?: boolean;
  /** 初始是否展开。默认收起。 */
  defaultExpanded?: boolean;
  className?: string;
  textareaClassName?: string;
  inputAriaLabel?: string;
}

/**
 * Markdown 输入框。
 *
 * 收起态是紧凑输入行，展开态提供粗体/斜体/编号/预览与仓库链接工具，
 * 正文统一交给 Markdown 组件渲染。聊天、Issue 评论、Agent 对话与 PR 讨论共用。
 */
export function MarkdownComposer({
  value,
  onChange,
  onSubmit,
  placeholder,
  sendLabel,
  disabled = false,
  hint,
  mentions = false,
  repoId,
  repoPath,
  onAttach,
  bottomTools,
  children,
  emoji = true,
  hideSubmit = false,
  enterToSend = false,
  defaultExpanded = false,
  className,
  textareaClassName,
  inputAriaLabel,
}: MarkdownComposerProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [preview, setPreview] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [linkMode, setLinkMode] = useState<"line" | "file" | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  /** 回写正文与选区；所有格式化按钮共用，避免各自算一遍光标。 */
  const applyEdit = (edit: ComposerEdit) => {
    onChange(edit.text);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    }, 0);
  };

  /** 当前选区（没有 textarea 时按正文末尾处理）。 */
  const selection = () => {
    const el = textareaRef.current;
    return { start: el?.selectionStart ?? value.length, end: el?.selectionEnd ?? value.length };
  };

  /** 把 token 插到光标处（没有光标时追加到末尾），插入后保持焦点。 */
  const insertText = (token: string) => {
    const { start, end } = selection();
    applyEdit({
      text: `${value.slice(0, start)}${token}${value.slice(end)}`,
      selectionStart: start + token.length,
      selectionEnd: start + token.length,
    });
  };

  const insertEmoji = (item: string) => {
    insertText(item);
    setEmojiOpen(false);
  };

  /** 附件片段追加到正文末尾，与手动输入互不打断。 */
  const pickFile = async (file: File) => {
    if (!onAttach || uploading || disabled) return;
    setUploading(true);
    try {
      const snippet = await onAttach(file);
      if (snippet) onChange(value ? `${value}\n${snippet}` : snippet);
    } finally {
      setUploading(false);
      // 允许重复选择同一个文件
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  // 展开编辑态按内容增高（240–320px）；收起态与预览交给自身内容撑开
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!expanded || preview) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 240), 320)}px`;
  }, [value, expanded, preview]);

  const markdownTools: ComposerTool[] = [
    {
      icon: Bold,
      label: t("chat.markdownBold"),
      onClick: () => {
        const { start, end } = selection();
        applyEdit(wrapSelection(value, start, end, "**", t("chat.markdownBoldPlaceholder")));
      },
    },
    {
      icon: Italic,
      label: t("chat.markdownItalic"),
      onClick: () => {
        const { start, end } = selection();
        applyEdit(wrapSelection(value, start, end, "*", t("chat.markdownItalicPlaceholder")));
      },
    },
    ...(repoId
      ? ([
          {
            icon: Code2,
            label: t("chat.markdownCodeLineLink"),
            onClick: () => setLinkMode("line"),
          },
          {
            icon: FileText,
            label: t("chat.markdownFileLink"),
            onClick: () => setLinkMode("file"),
          },
        ] satisfies ComposerTool[])
      : []),
    {
      icon: ListOrdered,
      label: t("chat.markdownNumber"),
      onClick: () => {
        const { start, end } = selection();
        applyEdit(numberLines(value, start, end));
      },
    },
    {
      icon: Eye,
      label: preview ? t("chat.markdownStopPreview") : t("chat.markdownPreview"),
      onClick: () => setPreview((current) => !current),
      active: preview,
    },
  ];

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className={cn("relative flex flex-col", className)}
    >
      {repoId ? (
        <RepoLinkDialog
          open={linkMode !== null}
          onOpenChange={(open) => {
            if (!open) setLinkMode(null);
          }}
          repoId={repoId}
          withLine={linkMode === "line"}
          onPick={(filePath, ranges) =>
            insertText(
              ranges?.length
                ? repoLinesMarkdown(repoPath ?? "", filePath, ranges)
                : repoFileMarkdown(repoPath ?? "", filePath),
            )
          }
        />
      ) : null}
      {children}
      <div className="border-edge-2 bg-ink-1000/55 focus-within:border-amber/40 overflow-hidden rounded-[10px] border transition-colors">
        {expanded ? (
          <div className="border-edge-1 flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1">
            {markdownTools.map((tool) => (
              <button
                key={tool.label}
                type="button"
                aria-label={tool.label}
                title={tool.label}
                aria-pressed={tool.active}
                disabled={disabled || tool.disabled || (preview && !tool.active)}
                onClick={tool.onClick}
                className={cn(
                  "text-muted-2 hover:bg-bone/5 hover:text-bone grid size-[25px] place-items-center rounded-md transition-colors disabled:opacity-40",
                  tool.active && "bg-bone/10 text-bone",
                )}
              >
                <tool.icon className="size-[13px]" aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : null}
        {expanded && preview ? (
          <div className="max-h-[320px] min-h-[240px] overflow-auto px-[11px] py-2.5">
            <Markdown content={value} mentions={mentions} />
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            disabled={disabled}
            aria-label={inputAriaLabel ?? placeholder}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value, event.target.selectionStart)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && emojiOpen) {
                setEmojiOpen(false);
                return;
              }
              // 收起态 Enter 发送；展开态是编辑模式，Enter 换行（除非显式要求发送）
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                (!expanded || enterToSend) &&
                !disabled
              ) {
                event.preventDefault();
                onSubmit();
              }
            }}
            className={cn(
              "text-bone placeholder:text-muted-2 w-full resize-none bg-transparent px-[11px] pt-2.5 pb-0.5 text-sm leading-[1.58] focus-visible:outline-none disabled:opacity-60",
              expanded ? "max-h-[320px] min-h-[240px]" : "max-h-[140px] min-h-[42px]",
              textareaClassName,
            )}
          />
        )}
        <div className="flex items-center gap-0.5 px-1.5 py-1">
          {onAttach ? (
            <>
              <input
                ref={fileRef}
                type="file"
                hidden
                aria-hidden="true"
                tabIndex={-1}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void pickFile(file);
                }}
              />
              <button
                type="button"
                aria-label={t("chat.addAttachment")}
                title={t("chat.addAttachment")}
                disabled={disabled || uploading}
                onClick={() => fileRef.current?.click()}
                className="text-muted-2 hover:bg-bone/5 hover:text-bone grid size-[25px] place-items-center rounded-md transition-colors disabled:opacity-40"
              >
                {uploading ? (
                  <span className="text-2xs">…</span>
                ) : (
                  <Paperclip className="size-[13px]" aria-hidden="true" />
                )}
              </button>
            </>
          ) : null}
          {emoji ? (
            <>
              <button
                type="button"
                aria-label={t("chat.emojiLabel")}
                title={t("chat.emojiLabel")}
                aria-expanded={emojiOpen}
                disabled={disabled}
                onClick={() => setEmojiOpen((current) => !current)}
                className={cn(
                  "text-muted-2 hover:bg-bone/5 hover:text-bone grid size-[25px] place-items-center rounded-md transition-colors disabled:opacity-40",
                  emojiOpen && "bg-bone/10 text-bone",
                )}
              >
                <Smile className="size-[13px]" aria-hidden="true" />
              </button>
              {emojiOpen ? (
                <EmojiPicker
                  className="absolute bottom-[calc(100%-2px)] left-4 z-30"
                  onPick={insertEmoji}
                />
              ) : null}
            </>
          ) : null}
          {bottomTools}
          <button
            type="button"
            aria-label={expanded ? t("chat.collapseEditor") : t("chat.expandEditor")}
            title={expanded ? t("chat.collapseEditor") : t("chat.expandEditor")}
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((current) => !current);
              setPreview(false);
            }}
            className={cn(
              "text-muted-2 hover:bg-bone/5 hover:text-bone grid size-[25px] place-items-center rounded-md transition-colors",
              expanded && "bg-bone/10 text-bone",
            )}
          >
            {expanded ? (
              <Minimize2 className="size-[13px]" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-[13px]" aria-hidden="true" />
            )}
          </button>
          <span className="text-faint text-2xs mr-1.5 ml-auto font-mono">
            {hint ?? t(expanded ? "chat.sendHintExpanded" : "chat.sendHint")}
          </span>
          {!hideSubmit ? (
            <button
              type="submit"
              disabled={disabled || !value.trim()}
              className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 text-ink-950 inline-flex h-[27px] items-center gap-[7px] rounded-md border px-2.5 text-xs font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-60"
            >
              <Send className="size-[13px]" aria-hidden="true" />
              {sendLabel}
            </button>
          ) : null}
        </div>
      </div>
    </form>
  );
}
