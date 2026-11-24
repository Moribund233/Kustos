import { cn } from "@/lib/utils";

/**
 * Kustos 品牌标记（提灯）。
 *
 * 图形是原型 `docs/prototype/assets/brand/kustos-mark.svg` 的**原样**资产，
 * 复制到 `public/brand/` 供运行时按尺寸取用：不重绘 path、不改渐变，
 * 品牌只在一处维护。暗底用 `kustos-mark`（骨白描边），浅底用 `kustos-mark-ink`。
 */

export interface BrandMarkProps {
  /** 边长（px）。原型侧栏 31、登录页 42。 */
  size?: number;
  /** 浅底场景用深色描边版本。 */
  ink?: boolean;
  className?: string;
  /** 有意义的品牌图需要给 alt；装饰性留空。 */
  decorative?: boolean;
}

export function BrandMark({ size = 31, ink = false, className, decorative = true }: BrandMarkProps) {
  return (
    <img
      src={ink ? "/brand/kustos-mark-ink.svg" : "/brand/kustos-mark.svg"}
      width={size}
      height={size}
      alt={decorative ? "" : "Kustos"}
      aria-hidden={decorative || undefined}
      className={cn("shrink-0 select-none", className)}
      draggable={false}
    />
  );
}

/**
 * 第三方 provider 的品牌图形（GitHub / GitLab）。
 *
 * 与 Kustos 自己的标记一样，品牌图形是**特殊图标**，只在这一处维护：
 * lucide 里的 `Github` / `Gitlab` 是描边重绘且已标废弃，与真实标识不一致，
 * 所以这里直接内联官方 path（simple-icons 24×24，纯色填充）。
 * 用 `currentColor` 上色，按钮的 hover 变色会一并生效。
 */

export interface BrandGlyphProps {
  /** 边长（px）。登录页第三方按钮用 15。 */
  size?: number;
  className?: string;
}

/** 官方 GitHub 标记（simple-icons）。 */
const GITHUB_PATH =
  "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12";

/** 官方 GitLab 标记（simple-icons）。 */
const GITLAB_PATH =
  "m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z";

function BrandGlyph({ path, size = 16, className }: BrandGlyphProps & { path: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    >
      <path d={path} />
    </svg>
  );
}

export function GithubMark(props: BrandGlyphProps) {
  return <BrandGlyph path={GITHUB_PATH} {...props} />;
}

export function GitlabMark(props: BrandGlyphProps) {
  return <BrandGlyph path={GITLAB_PATH} {...props} />;
}
