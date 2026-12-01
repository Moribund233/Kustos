import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";

import { useAuthStore } from "@/stores/auth-store";

/**
 * OAuth 回调落地页：地址由实例的 redirect_uri 配置指向这里。
 *
 * 授权码与 state 交给后端换取令牌；后端回调直接返回 JSON，所以必须由前端
 * 接住并写入本地会话，否则浏览器只会停在一页令牌文本上。
 */
export function OAuthCallbackPage() {
  const { t } = useTranslation();
  const { provider } = useParams<{ provider: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const oauthLogin = useAuthStore((state) => state.oauthLogin);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const code = params.get("code");
    const state = params.get("state");
    const backToLogin = () => navigate("/login", { replace: true });

    if (!provider || !code || !state) {
      toast.error(t("login.oauthFailed", { provider: provider ?? "OAuth" }));
      backToLogin();
      return;
    }

    void oauthLogin(provider, code, state)
      .then(() => navigate("/", { replace: true }))
      .catch(() => {
        toast.error(t("login.oauthFailed", { provider }));
        backToLogin();
      });
  }, [navigate, oauthLogin, params, provider, t]);

  return <p className="text-muted p-10 text-center text-sm">{t("common.loading")}</p>;
}
