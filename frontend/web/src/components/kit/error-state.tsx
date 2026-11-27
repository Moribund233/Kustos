import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ErrorStateProps {
  title: string;
  message?: string | null;
  onRetry?: () => void;
  className?: string;
}

/**
 * 查询失败的统一占位：标题 + 可读原因 + 重试。
 *
 * 各页面只提供自己的文案和重试回调，不再各写一套排版；没有重试入口的
 * 场景（例如只读详情）省略按钮即可。
 */
export function ErrorState({ title, message, onRetry, className }: ErrorStateProps) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className={cn("flex flex-col items-center justify-center gap-2 px-4 py-10 text-center", className)}
    >
      <p className="text-bone-2 text-sm font-medium">{title}</p>
      {message ? <p className="text-muted-2 text-xs">{message}</p> : null}
      {onRetry ? (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      ) : null}
    </div>
  );
}
