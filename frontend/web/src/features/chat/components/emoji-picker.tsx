import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { currentLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import emojiEn from "emojibase-data/en/compact.json";
import emojiZh from "emojibase-data/zh/compact.json";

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

const EMOJI_DATA: Record<string, EmojiEntry[]> = {
  zh: emojiZh as unknown as EmojiEntry[],
  en: emojiEn as unknown as EmojiEntry[],
};

/** 无搜索词时只展示笑脸分组的前若干个，避免一次渲染上千项。 */
const DEFAULT_LIMIT = 48;

/** 搜索时最多展示的条数，防止全库匹配把面板撑爆。 */
const SEARCH_LIMIT = 80;

export function EmojiPicker({
  onPick,
  className,
}: {
  onPick: (emoji: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");

  const entries = useMemo(() => {
    const all = EMOJI_DATA[currentLocale()] ?? EMOJI_DATA.en ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all.filter((entry) => entry.group === 0).slice(0, DEFAULT_LIMIT);
    return all
      .filter(
        (entry) =>
          entry.label.toLowerCase().includes(q) ||
          (entry.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
      )
      .slice(0, SEARCH_LIMIT);
  }, [query]);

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
        {entries.length === 0 ? (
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
    </div>
  );
}
