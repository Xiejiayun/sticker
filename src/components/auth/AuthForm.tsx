"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale } from "next-intl";
import { signIn } from "@/lib/auth-client";
import { useTurnstile } from "./useTurnstile";
import { BRAND } from "@/config/brand";

export function AuthForm({ signupBonus }: { signupBonus: number | null }) {
  const locale = useLocale();
  const isZh = locale === "zh";
  const { headersFor, widget } = useTurnstile(isZh);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowlistBlockedMessage = isZh
    ? "当前为白名单内测阶段，仅限受邀账号访问。"
    : "Access is currently restricted to allowlisted accounts.";
  const accountNotLinkedMessage = isZh
    ? "该邮箱此前通过其他方式创建，尚未关联 Google 账号，请联系管理员处理。"
    : "This email already exists without a linked Google account. Please contact support.";

  function formatAuthError(
    authError: { code?: string | null; message?: string | null },
    fallback: string
  ) {
    if (authError.code === "ACCESS_NOT_ALLOWED") {
      return allowlistBlockedMessage;
    }
    return authError.message || fallback;
  }

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const authError = query.get("error");
    if (!authError) return;
    const normalized = authError.toLowerCase();
    if (
      normalized === "access_not_allowed" ||
      normalized === "unable_to_create_user" ||
      normalized === "unable_to_create_session" ||
      normalized === "access_denied"
    ) {
      setError(allowlistBlockedMessage);
    } else if (normalized === "account_not_linked") {
      setError(accountNotLinkedMessage);
    } else {
      setError(isZh ? "Google 登录失败，请重试。" : "Google sign in failed. Please try again.");
    }
  }, [accountNotLinkedMessage, allowlistBlockedMessage, isZh]);

  async function handleGoogleSignIn() {
    setError(null);
    setLoading(true);
    try {
      const headers = await headersFor("google");
      const res = await signIn.social(
        {
          provider: "google",
          callbackURL: "/studio",
          errorCallbackURL: "/auth",
        },
        { headers }
      );
      if (res?.error) {
        setError(formatAuthError(res.error, isZh ? "Google 登录失败" : "Google sign in failed"));
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : isZh ? "Google 登录失败" : "Google sign in failed");
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md items-center px-4 py-12">
      {widget}
      <div className="sticker-card w-full p-7 space-y-6">
        <div className="text-center space-y-2">
          <img src="/brand-icon.svg" alt={isZh ? BRAND.nameZh : BRAND.name} width={56} height={56} className="mx-auto" />
          <h1 className="text-2xl font-black">
            {isZh ? "登录贴纸酱" : "Sign in to StickerJam"}
          </h1>
          <p className="text-xs font-medium text-[#645E78]">
            {isZh
              ? "使用 Google 账号一键登录，首次登录将自动创建账号。"
              : "Continue with your Google account. New accounts are created automatically."}
          </p>
          {signupBonus !== null && signupBonus > 0 && (
            <p className="inline-block rounded-full border border-[#0F766E]/25 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E]">
              {isZh
                ? `新用户首次登录可领 ${signupBonus} 免费积分`
                : `${signupBonus} welcome credits for new accounts`}
            </p>
          )}
        </div>

        {error && (
          <div role="alert" className="rounded-xl border-2 border-[#EE5253] bg-[#FFF0F0] px-3 py-2 text-xs font-bold text-[#EE5253]">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={loading}
          className="sticker-btn flex w-full items-center justify-center gap-2.5 bg-white py-3 text-sm font-extrabold text-[#1E1B2E] cursor-pointer disabled:opacity-60"
        >
          <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          <span>
            {loading
              ? isZh
                ? "正在跳转 Google..."
                : "Redirecting to Google..."
              : isZh
                ? "使用 Google 账号继续"
                : "Continue with Google"}
          </span>
        </button>

        <p className="text-center text-[11px] font-medium text-[#645E78]">
          {isZh ? (
            <>
              继续即表示同意{" "}
              <Link href="/terms" className="font-bold text-[#1E1B2E] underline">
                服务条款
              </Link>{" "}
              与{" "}
              <Link href="/privacy" className="font-bold text-[#1E1B2E] underline">
                隐私政策
              </Link>
              。
            </>
          ) : (
            <>
              By continuing, you agree to our{" "}
              <Link href="/terms" className="font-bold text-[#1E1B2E] underline">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" className="font-bold text-[#1E1B2E] underline">
                Privacy Policy
              </Link>
              .
            </>
          )}
        </p>
      </div>
    </div>
  );
}
