import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { currentLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * 表情选择器。
 *
 * 数据来自 emojibase-data 的 compact 包（按当前语言取中文或英文标签），
 * 不再由前端维护硬编码列表。消息回应与聊天框输入共用本组件，只是回调不同。
 */
interface EmojiEntry {
  hexcode: string;
  label: string;
  unicode: string;
  group?: number;
  tags?: string[];
}

/**
 * 表情表两种语言合计约 1MB，静态导入会把它塞进首屏 bundle。
 * 这里改成首次打开选择器才按当前语言动态加载。
 */
const EMOJI_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  zh: () => import("emojibase-data/zh/compact.json"),
  en: () => import("emojibase-data/en/compact.json"),
};

/** 每页 48 个（8 列 × 6 行）；只渲染当前页，避免一次塞进上千个按钮。 */
const PAGE_SIZE = 48;

/**
 * 字体是否画得出给定 emoji。
 *
 * emojibase 的码点本身没问题，缺的是系统 emoji 字体里的字形：较新的 Unicode
 * 字符在旧版 Segoe UI Emoji 上会退化成方框。用画布把它和私用区字符的渲染
 * 结果比对，缺字就不展示——与其给一个点不动的方框，不如少一个选项。
 * 拿不到画布（SSR / 隐私模式）时不过滤，宁可显示也别让选择器变空。
 */
const renderableCache = new Map<string, boolean>();
let tofuSignature: number | null = null;

function isRenderableEmoji(emoji: string): boolean {
  const cached = renderableCache.get(emoji);
  if (cached !== undefined) return cached;
  if (typeof document === "undefined") return true;
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 24;
  const ctx = canvas.getContext("2d");
  if (!ctx) return true;
  ctx.font = '18px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  ctx.textBaseline = "middle";
  // 取像素哈希而不是 toDataURL：后者每个字符都要编码一次，足以让选择器卡住
  const signature = (text: string) => {
    ctx.clearRect(0, 0, 24, 24);
    ctx.fillText(text, 2, 12);
    const pixels = ctx.getImageData(0, 0, 24, 24).data;
    let hash = 2166136261;
    for (let index = 0; index < pixels.length; index += 1) {
      hash = Math.imul(hash ^ pixels[index]!, 16777619);
    }
    return hash >>> 0;
  };
  if (tofuSignature === null) tofuSignature = signature("\uE000");
  const renderable = signature(emoji) !== tofuSignature;
  renderableCache.set(emoji, renderable);
  return renderable;
}

export function EmojiPicker({
  onPick,
  className,
}: {
  onPick: (emoji: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const locale = currentLocale();
  const [data, setData] = useState<EmojiEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    void (EMOJI_LOADERS[locale] ?? EMOJI_LOADERS.en!)().then((module) => {
      if (!cancelled) setData(module.default as EmojiEntry[]);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  // 搜索词或语言变了，旧页码没有意义
  useEffect(() => {
    setPage(0);
  }, [query, locale]);

  const matches = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    if (!q) return data.filter((entry) => entry.group === 0);
    return data.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) ||
        (entry.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [data, query]);

  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  // 缺字过滤只跑当前页的几项：全部条目都做画布检测会让每次搜索都卡一下
  const entries = matches
    .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
    .filter((entry) => isRenderableEmoji(entry.unicode));

  return (
    <div
      className={cn(
        "border-edge-2 bg-ink-1000 flex w-[min(320px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[10px] border shadow-lg",
        className,
      )}
    >
      <div className="border-edge-1 flex items-center gap-1.5 border-b px-2.5 py-1.5">
        <Search className="text-faint size-[13px] shrink-0" aria-hidden="true" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("chat.emojiSearch")}
          placeholder={t("chat.emojiSearch")}
          className="text-bone placeholder:text-muted-2 w-full bg-transparent text-xs focus-visible:outline-none"
        />
      </div>
      <div className="max-h-[232px] min-h-[64px] overflow-auto p-1.5">
        {!data ? (
          <p className="text-muted-2 px-2 py-4 text-center text-xs">{t("chat.emojiLoading")}</p>
        ) : entries.length === 0 ? (
          <p className="text-muted-2 px-2 py-4 text-center text-xs">{t("chat.noEmojiResults")}</p>
        ) : (
          <div className="grid grid-cols-8 gap-0.5">
            {entries.map((entry) => (
              <button
                key={entry.hexcode}
                type="button"
                title={entry.label}
                aria-label={entry.label}
                onClick={() => onPick(entry.unicode)}
                className="hover:bg-bone/10 grid size-8 place-items-center rounded text-base transition-colors"
              >
                {entry.unicode}
              </button>
            ))}
          </div>
        )}
      </div>
      {data && matches.length > 0 ? (
        <div className="border-edge-1 flex items-center justify-between border-t px-2 py-1">
          <button
            type="button"
            aria-label={t("chat.emojiPrevPage")}
            disabled={currentPage === 0}
            onClick={() => setPage((value) => Math.max(0, value - 1))}
            className="text-muted-2 hover:text-bone grid size-6 place-items-center rounded transition-colors disabled:opacity-30"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </button>
          <span className="text-muted-2 font-mono text-2xs">
            {t("chat.emojiPage", { page: currentPage + 1, total: pageCount })}
          </span>
          <button
            type="button"
            aria-label={t("chat.emojiNextPage")}
            disabled={currentPage >= pageCount - 1}
            onClick={() => setPage((value) => value + 1)}
            className="text-muted-2 hover:text-bone grid size-6 place-items-center rounded transition-colors disabled:opacity-30"
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
