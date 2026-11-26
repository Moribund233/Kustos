import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";

import { BrandMark } from "@/components/brand/brand-mark";
import { useAuthStore } from "@/stores/auth-store";

import { INPUT_CLS } from "./login-page";

const BUTTON_CLS =
  "bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 flex h-[38px] w-full items-center justify-center rounded-md border text-sm font-semibold text-ink-950 transition-colors disabled:opacity-50";

/** 邮件流程共用外壳：登录页之外的轻量全屏卡片。 */
function Card({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="bg-ink-950 flex min-h-screen items-center justify-center px-5 py-12">
      <div className="border-edge-1 bg-ink-900/60 w-full max-w-[420px] rounded-xl border p-7 shadow-2xl">
        <div className="mb-7 flex items-center gap-3">
          <BrandMark size={30} />
          <span className="font-display text-bone text-lg font-semibold tracking-[0.14em]">
            KUSTOS
          </span>
        </div>
        <h1 className="text-bone mb-2 text-xl font-semibold">{title}</h1>
        {children}
        <Link
          to="/login"
          className="text-muted hover:text-amber-2 mt-6 inline-block text-xs underline-offset-4 hover:underline"
        >
          {t("login.backToLogin")}
        </Link>
      </div>
    </div>
  );
}

/** 验证码失效时的就地重发入口；响应恒定，不暴露账号是否存在。 */
function ResendCode({ onSend }: { onSend: (email: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    try {
      await onSend(email.trim());
      setSent(true);
    } catch {
      setSent(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-edge-1 mt-5 border-t pt-4">
      <p className="text-faint text-xs">{t("login.resendHint")}</p>
      <form onSubmit={send} className="mt-2 flex gap-2" noValidate>
        <input
          type="email"
          required
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setSent(false);
          }}
          placeholder={t("login.resendEmail")}
          className={INPUT_CLS}
        />
        <button
          type="submit"
          disabled={busy}
          className="border-edge-2 text-bone-2 hover:bg-bone/5 h-[34px] shrink-0 rounded-md border px-3 text-xs transition-colors disabled:opacity-50"
        >
          {t("login.resendButton")}
        </button>
      </form>
      {sent ? <p className="text-sage mt-2 text-xs">{t("login.forgotSent")}</p> : null}
    </div>
  );
}

/** 自助找回密码：发邮件前不暴露账号是否存在。 */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const forgotPassword = useAuthStore((state) => state.forgotPassword);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      await forgotPassword(email.trim());
      setDone(true);
      toast.success(t("login.forgotSent"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t("login.forgotTitle")}>
      {done ? (
        <>
          <p className="text-muted text-sm">{t("login.forgotSent")}</p>
          <p className="text-faint mt-2 text-xs">{t("login.spamHint")}</p>
        </>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-muted text-xs">{t("login.forgotSubtitle")}</p>
          <input
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            className={INPUT_CLS}
          />
          <button type="submit" disabled={busy} className={BUTTON_CLS}>
            {t("login.forgotSubmit")}
          </button>
        </form>
      )}
    </Card>
  );
}

/** 输入邮件里的验证码与新密码。 */
export function ResetPasswordPage() {
  const { t } = useTranslation();
  const resetPassword = useAuthStore((state) => state.resetPassword);
  const forgotPassword = useAuthStore((state) => state.forgotPassword);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!code.trim() || password.length < 6) return;
    setBusy(true);
    try {
      await resetPassword(code.trim(), password);
      setDone(true);
      toast.success(t("login.resetDone"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t("login.resetTitle")}>
      {done ? (
        <p className="text-sage text-sm">{t("login.resetDone")}</p>
      ) : (
        <>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <input
              type="text"
              required
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder={t("login.codePlaceholder")}
              autoComplete="one-time-code"
              spellCheck={false}
              className={INPUT_CLS}
            />
            <input
              type="password"
              required
              minLength={6}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={INPUT_CLS}
            />
            <button type="submit" disabled={busy} className={BUTTON_CLS}>
              {t("login.resetSubmit")}
            </button>
          </form>
          <ResendCode onSend={forgotPassword} />
        </>
      )}
    </Card>
  );
}

/** 输入邮件里的验证码完成邮箱验证。 */
export function VerifyEmailPage() {
  const { t } = useTranslation();
  const verifyEmail = useAuthStore((state) => state.verifyEmail);
  const resendVerification = useAuthStore((state) => state.resendVerification);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setFailed(false);
    try {
      await verifyEmail(code.trim());
      setDone(true);
      toast.success(t("login.verifyDone"));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t("login.verifyTitle")}>
      {done ? (
        <p className="text-sage text-sm">{t("login.verifyDone")}</p>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <input
            type="text"
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("login.codePlaceholder")}
            autoComplete="one-time-code"
            spellCheck={false}
            className={INPUT_CLS}
          />
          {failed ? (
            <p role="alert" className="text-rose-2 text-xs">
              {t("login.emailActionInvalid")}
            </p>
          ) : null}
          <button type="submit" disabled={busy} className={BUTTON_CLS}>
            {t("login.verifySubmit")}
          </button>
        </form>
      )}
      {done ? null : <ResendCode onSend={resendVerification} />}
    </Card>
  );
}
