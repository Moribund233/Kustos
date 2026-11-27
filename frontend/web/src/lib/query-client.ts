import { QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import i18n from "@/lib/i18n";
import { isBackendOutage } from "@/lib/api/outage";

/** 一次故障只提示一次，避免每个挂掉的查询各弹一条。 */
let lastOutageToast = 0;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      if (!isBackendOutage(error)) return;
      if (Date.now() - lastOutageToast < 30_000) return;
      lastOutageToast = Date.now();
      toast.error(i18n.t("common.backendUnavailable"));
    },
  }),
  defaultOptions: {
    queries: {
      // 服务端状态变化没那么频繁；30s 内不重复打接口。
      staleTime: 30_000,
      // 4xx 不重试，只对网络抖动与 5xx 重试一次。
      retry: (failureCount, error) => {
        const status = (error as { status?: number } | undefined)?.status;
        if (status && status < 500) return false;
        return failureCount < 1;
      },
      refetchOnWindowFocus: false,
    },
  },
});
