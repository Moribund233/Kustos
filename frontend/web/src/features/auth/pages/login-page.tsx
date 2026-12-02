import { useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Bot,
  Eye,
  EyeOff,
  GitCommitHorizontal,
  GitPullRequest,
  Users,
  UserPlus,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { toApiError } from "@kustos/api";

import { BrandMark, GithubMark, GitlabMark } from "@/components/brand/brand-mark";
import { api } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth-store";

/** 原型 .input 的 Tailwind 翻译（登录页专用尺寸，比 ui/Input 矮一截）。 */
export const INPUT_CLS =
  "border-edge-2 bg-ink-950/55 text-bone h-[34px] w-full rounded-md border px-3 text-sm transition-colors focus-visible:outline-none placeholder:text-faint focus:border-amber/55 focus:shadow-[0_0_0_3px_rgba(242,174,91,0.08)]";

/** 品牌侧的卖点（原型 login-features）：协议、协作、审批，各一条。 */
const FEATURES = [
  { icon: GitCommitHorizontal, labelKey: "login.featureGit" },
  { icon: GitPullRequest, labelKey: "login.featureReview" },
  { icon: Users, labelKey: "login.featureRealtime" },
  { icon: Bot, labelKey: "login.featureAgent" },
] as const;

/**
 * 第三方登录入口。
 *
 * 品牌图形放在 `components/brand/brand-mark.tsx` 与 Kustos 标记同处维护，
 * 这里只引用组件，避免在按钮里内联 path。`name` 同时用作按钮文案与 toast 变量。
 */
const OAUTH_PROVIDERS = [
  { name: "GitHub", Icon: GithubMark },
  { name: "GitLab", Icon: GitlabMark },
] as const;

/**
 * 密码强度分档：1 弱 / 2 一般 / 3 强 / 4 很强。
 *
 * 只做提示，准入规则仍以后端 6–128 位为准：看长度（8/12 位）与字符类
 * 别（小写/大写/数字/符号）的组合，字符类别越多越强。
 */
function scorePassword(value: string): 1 | 2 | 3 | 4 {
  if (value.length < 6) return 1;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  if (value.length >= 12 && classes >= 3) return 4;
  if (value.length >= 8 && classes >= 2) return 3;
  if (value.length >= 8 || classes >= 2) return 2;
  return 1;
}

/** 分档对应的进度条与文字色；完整类名写死，避免 Tailwind 扫不到。 */
const STRENGTH_STYLE = {
  1: { bar: "bg-rose", text: "text-rose" },
  2: { bar: "bg-amber", text: "text-amber" },
  3: { bar: "bg-sage", text: "text-sage" },
  4: { bar: "bg-sage-2", text: "text-sage-2" },
} as const;

/**
 * 登录页（原型 login.html）。
 *
 * AppShell 外的独立全屏页：左侧品牌叙事（字标、宣言、卖点、页脚），
 * 右侧登录表单：提交走真实会话接口（auth-store.login），成功进工作台。
 */
export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const login = useAuthStore((state) => state.login);
  const register = useAuthStore((state) => state.register);
  const pending = useAuthStore((state) => state.pending);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 实例身份取自访问地址，与侧栏显示同一来源
  const instanceHost = window.location.host;
  // 只在注册且有输入时算强度；空密码显示 0 格会误报「弱」
  const strength = mode === "register" && password ? scorePassword(password) : null;

  /** 切换登录/注册：清掉上一次的报错，避免把另一模式的错误带过去。 */
  const switchMode = (next: "login" | "register") => {
    setError(null);
    setMode(next);
  };

  /** 提交登录：成功进工作台，失败在表单内给出错误条。 */
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(t("login.missingCredentials"));
      return;
    }
    setError(null);
    try {
      await login(username.trim(), password);
      navigate("/", { replace: true });
    } catch {
      // 后端 401 的 detail 已被语言协商翻译，但不外传细节，统一给表单错误
      setError(t("auth.invalidCredentials"));
    }
  };

  /** 提交注册：先开户，成功后就地登录；登录失败退回登录态，避免重复注册。 */
  const handleRegister = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = username.trim();
    const mail = email.trim();
    if (name.length < 3 || name.length > 50) {
      setError(t("login.registerInvalidUsername"));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      setError(t("login.registerInvalidEmail"));
      return;
    }
    if (password.length < 6) {
      setError(t("login.registerInvalidPassword"));
      return;
    }
    setError(null);
    try {
      await register({
        username: name,
        email: mail,
        password,
        full_name: fullName.trim() || undefined,
      });
      toast.info(t("login.checkEmail"));
    } catch (err) {
      const code = (err as { code?: string | null }).code;
      setError(
        code === "username_already_exists"
          ? t("login.registerUsernameTaken")
          : code === "email_already_exists"
            ? t("login.registerEmailTaken")
            : t("login.registerFailed"),
      );
      return;
    }
    // 账号已建好；登录失败不能当成注册失败让用户重试（会撞 409）
    try {
      await login(name, password);
      navigate("/", { replace: true });
    } catch {
      toast.success(t("login.registerSuccess"));
      setPassword("");
      switchMode("login");
    }
  };

  return (
    <div className="bg-ink-950 min-h-screen overflow-x-hidden lg:grid lg:grid-cols-[minmax(430px,1.08fr)_minmax(420px,0.92fr)]">
      {/* 氛围：左上琥珀提灯 + 右下冷光（原型 login-body） */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(900px_700px_at_18%_20%,rgba(242,174,91,0.1),transparent_62%),radial-gradient(800px_600px_at_90%_90%,rgba(131,169,196,0.05),transparent_60%)]"
      />

      {/* ---------------- 品牌侧 ---------------- */}
      <section
        aria-labelledby="login-brand-title"
        className="border-edge-1 bg-[radial-gradient(700px_480px_at_20%_46%,rgba(242,174,91,0.1),transparent_68%),linear-gradient(155deg,rgba(21,35,42,0.72),rgba(8,13,16,0.5))] relative flex min-h-[360px] flex-col justify-between overflow-hidden border-b p-[28px_30px_24px] lg:min-h-screen lg:border-r lg:border-b-0 lg:p-[34px_46px_30px]"
      >
        {/* 品牌区左侧的琥珀发丝竖线 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 left-[54px] w-px bg-[linear-gradient(180deg,transparent,rgba(242,174,91,0.16)_30%,rgba(242,174,91,0.04)_72%,transparent)] lg:left-[74px]"
        />
        {/* 右下角大水印：原型用提灯标记铺底，而不是字标 */}
        <img
          src="/brand/kustos-mark.svg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute -right-[150px] -bottom-[160px] w-[440px] opacity-[0.05] select-none lg:-right-[110px] lg:-bottom-[120px] lg:w-[520px]"
          draggable={false}
        />

        {/* 字标 + 实例身份（selfHosted 胶囊已删：与副标同义，不重复） */}
        <div className="relative z-[1] flex items-start justify-between gap-5">
          <span className="inline-flex items-center gap-3">
            <BrandMark size={42} />
            <span>
              <span className="font-display text-bone block text-3xl font-semibold tracking-[0.16em] leading-none">
                KUSTOS
              </span>
              <span className="text-faint mt-1 block text-2xs font-semibold tracking-[0.2em]">
                {t("login.brandTagline")}
              </span>
            </span>
          </span>
        </div>

        {/* 身份区：实例地址 + 一句话定位，不再堆砌比喻 */}
        <div className="relative z-[1] max-w-[560px] py-[42px] lg:py-[60px]">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">{instanceHost}</p>
          <h1
            id="login-brand-title"
            className="font-display text-bone mt-4 text-[clamp(2.7rem,5.4vw,5.1rem)] font-medium tracking-[-0.045em] leading-[0.96]"
          >
            {t("login.heroTitle")}
          </h1>
          <p className="text-muted mt-6 max-w-[42ch] text-md leading-[1.62]">
            {t("login.heroDesc")}
          </p>
          <ul className="border-edge-1 mt-[38px] hidden max-w-[390px] flex-col border-t lg:flex">
            {FEATURES.map((feature) => (
              <li key={feature.labelKey} className="border-edge-1 flex items-center gap-2.5 border-b py-2.5 text-xs text-bone-2 last:border-b-0">
                <feature.icon className="text-amber size-3.5 shrink-0" aria-hidden="true" />
                <span>{t(feature.labelKey)}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* 页脚：注册口径写实（后端 /api/v1/users 无认证开放），不再说「仅登录」；
            许可与版本属于仓库与表单侧，左侧只留这一条实例说明 */}
        <footer className="text-faint relative z-[1] flex items-center gap-[18px] text-2xs">
          <span className="text-muted-2 inline-flex items-center gap-[7px]">
            <UserPlus className="size-3" aria-hidden="true" />
            {t("login.openSignup")}
          </span>
        </footer>
      </section>

      {/* ---------------- 表单侧 ---------------- */}
      <section aria-labelledby="login-title" className="bg-ink-950/55 grid place-items-center p-[36px_20px_50px] lg:p-10">
        <div className="w-full max-w-[382px]">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">Kustos</p>
          <h2 id="login-title" className="font-display text-bone mt-2.5 text-4xl font-medium tracking-[-0.03em] leading-none">
            {mode === "login" ? t("login.welcomeBack") : t("login.registerTitle")}
          </h2>
          <p className="text-muted mt-2 text-xs">
            {mode === "login" ? t("login.signInToContinue") : t("login.registerSubtitle")}
          </p>

          <form
            className="mt-[30px] flex flex-col gap-[15px]"
            onSubmit={mode === "login" ? handleSubmit : handleRegister}
            noValidate
          >
            <div>
              <label htmlFor="username" className="text-bone-2 mb-1.5 block text-xs font-medium">
                {t("login.username")}
              </label>
              <input
                id="username"
                name="username"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                spellCheck={false}
                required
                className={INPUT_CLS}
              />
            </div>

            {mode === "register" ? (
              <>
                <div>
                  <label htmlFor="email" className="text-bone-2 mb-1.5 block text-xs font-medium">
                    {t("auth.email")}
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    autoComplete="email"
                    spellCheck={false}
                    required
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label htmlFor="full-name" className="text-bone-2 mb-1.5 block text-xs font-medium">
                    {t("login.fullName")}
                  </label>
                  <input
                    id="full-name"
                    name="fullName"
                    type="text"
                    value={fullName}
                    onChange={(event) => setFullName(event.target.value)}
                    autoComplete="name"
                    className={INPUT_CLS}
                  />
                </div>
              </>
            ) : null}

            <div>
              <div className="mb-[-1px] flex items-center justify-between">
                <label htmlFor="password" className="text-bone-2 text-xs font-medium">
                  {t("auth.password")}
                </label>
                {mode === "login" ? (
                  <Link
                    to="/forgot-password"
                    className="text-muted hover:text-amber-2 rounded-sm text-xs transition-colors hover:underline decoration-amber/45 underline-offset-[3px]"
                  >
                    {t("login.forgotPassword")}
                  </Link>
                ) : (
                  <span className="text-faint text-2xs">{t("login.passwordHint")}</span>
                )}
              </div>
              <div className="password-field relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  required
                  className={cn(INPUT_CLS, "pr-[42px]")}
                />
                <button
                  type="button"
                  aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                  className={cn(
                    "absolute top-1/2 right-[3px] grid size-7 -translate-y-1/2 place-items-center rounded-md transition-colors hover:bg-bone/5",
                    showPassword ? "text-amber" : "text-muted-2",
                  )}
                >
                  {showPassword ? <EyeOff className="size-[15px]" aria-hidden="true" /> : <Eye className="size-[15px]" aria-hidden="true" />}
                </button>
              </div>
              {strength !== null ? (
                <div className="mt-2 flex items-center gap-2" aria-live="polite">
                  <div className="flex flex-1 gap-1" aria-hidden="true">
                    {[1, 2, 3, 4].map((level) => (
                      <span
                        key={level}
                        className={cn(
                          "h-[3px] flex-1 rounded-full transition-colors",
                          level <= strength ? STRENGTH_STYLE[strength].bar : "bg-bone/10",
                        )}
                      />
                    ))}
                  </div>
                  <span className={cn("text-2xs font-medium", STRENGTH_STYLE[strength].text)}>
                    <span className="sr-only">{t("login.passwordStrength")}</span>
                    {strength === 1
                      ? t("login.strengthWeak")
                      : strength === 2
                        ? t("login.strengthFair")
                        : strength === 3
                          ? t("login.strengthStrong")
                          : t("login.strengthVeryStrong")}
                  </span>
                </div>
              ) : null}
            </div>

            {error ? (
              <p role="alert" className="border-rose/30 bg-rose/10 text-rose-2 rounded-md border px-2.5 py-2 text-xs">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={pending}
              className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 flex h-[38px] w-full items-center justify-center gap-2 rounded-md border text-sm font-semibold text-ink-950 transition-colors disabled:opacity-50"
            >
              {pending
                ? t("common.loading")
                : mode === "login"
                  ? t("auth.signInWithPassword")
                  : t("login.registerSubmit")}
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </button>
          </form>

          {mode === "login" ? (
            <>
              {/* 分隔线 */}
              <div className="text-faint my-[22px] mb-3.5 flex items-center gap-3 text-2xs tracking-[0.08em] uppercase">
                <span className="border-edge-1 h-px flex-1 border-t" />
                <span>{t("auth.oauthProviders")}</span>
                <span className="border-edge-1 h-px flex-1 border-t" />
              </div>

              {/* 第三方登录 */}
              <div className="grid gap-2">
                {OAUTH_PROVIDERS.map(({ name, Icon }) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => void (async () => {
                      try {
                        const res = await api.GET("/api/v1/auth/{provider}/login", {
                          params: { path: { provider: name.toLowerCase() } },
                        });
                        if (!res.data) throw toApiError(res.error, res.response.status, "oauth start failed");
                        const url = (res.data as { authorization_url?: string }).authorization_url;
                        if (!url) throw new Error("missing authorization_url");
                        window.location.assign(url);
                      } catch {
                        toast.error(t("login.oauthFailed", { provider: name }));
                      }
                    })()}
                    className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-muted hover:text-bone inline-flex h-[34px] w-full items-center justify-center gap-2 rounded-md border text-sm font-medium transition-colors"
                  >
                    <Icon size={15} />
                    {name}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {mode === "login" ? (
            <p className="text-muted-2 mt-[26px] text-center text-xs">
              {t("login.firstTime")}{" "}
              <button
                type="button"
                onClick={() => switchMode("register")}
                className="text-bone-2 hover:text-amber-2 rounded-sm transition-colors hover:underline decoration-amber/45 underline-offset-[3px]"
              >
                {t("login.createAccount")}
              </button>
            </p>
          ) : (
            <p className="text-muted-2 mt-[26px] text-center text-xs">
              <button
                type="button"
                onClick={() => switchMode("login")}
                className="text-bone-2 hover:text-amber-2 rounded-sm transition-colors hover:underline decoration-amber/45 underline-offset-[3px]"
              >
                {t("login.backToLogin")}
              </button>
            </p>
          )}

          <p className="text-faint mt-[30px] text-center text-2xs">
            <span className="font-mono">kustos 1.0.0</span> · self-hosted ·{" "}
            <Link to="/preview" className="text-muted-2 hover:text-amber-2 underline decoration-edge-2 underline-offset-[3px] transition-colors">
              {t("login.backToPreview")}
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
