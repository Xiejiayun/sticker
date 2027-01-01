"use client";

import { useEffect, useRef, useState } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { useTranslations } from "next-intl";
import { useCopy } from "@/i18n/useCopy";
import { signIn } from "@/lib/auth-client";
import { preventButtonRestore, useHydrated } from "../useHydrated";
import { useTurnstile, VerificationError } from "./useTurnstile";

export function AuthForm({ signupBonus }: { signupBonus: number | null }) {
  const copy = useCopy();
  const brand = useTranslations("brand");
  const { headersFor, widget } = useTurnstile();
  const hydrated = useHydrated();

  const [loading, setLoading] = useState(false);
  const signInRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowlistBlockedMessage = copy("Access is currently restricted to allowlisted accounts.");
  const accountNotLinkedMessage = copy("This email already exists without a linked Google account. Please contact support.");

  function formatAuthError(
    authError: { code?: string | null; message?: string | null },
    fallback: string
  ) {
    if (authError.code === "ACCESS_NOT_ALLOWED") {
      return allowlistBlockedMessage;
    }
    if (authError.code === "ACCOUNT_NOT_LINKED") {
      return accountNotLinkedMessage;
    }
    return fallback;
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
      setError(copy("Google sign in failed. Please try again."));
    }
  }, [accountNotLinkedMessage, allowlistBlockedMessage, copy]);

  useEffect(() => () => {
    signInRequest.current?.abort();
    signInRequest.current = null;
  }, []);

  async function handleGoogleSignIn() {
    if (signInRequest.current) return;
    const request = new AbortController();
    const { signal } = request;
    signInRequest.current = request;
    setError(null);
    setLoading(true);

    const failure = copy("Google sign in failed. Please try again.");
    function finish(message: string | null) {
      if (signal.aborted) return;
      request.abort();
      signInRequest.current = null;
      setError(message);
      setLoading(false);
    }

    try {
      const headers = await headersFor("google");
      if (signal.aborted) return;
      // Allow the full interactive verification window before timing out the request.
      const timeout = window.setTimeout(() => finish(failure), 20_000);
      signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
      window.addEventListener("pagehide", () => finish(null), { signal });
      const { data, error } = await signIn.social(
        {
          provider: "google",
          callbackURL: "/studio",
          errorCallbackURL: "/auth",
        },
        { headers, signal }
      );
      if (signal.aborted) return;
      if (error) return finish(formatAuthError(error, copy("Google sign in failed")));
      const target = typeof data?.url === "string" ? new URL(data.url) : null;
      if (data?.redirect !== true || target?.protocol !== "https:" || target.host !== "accounts.google.com") {
        return finish(failure);
      }
      window.location.assign(target.href);
    } catch (err) {
      finish(err instanceof VerificationError ? err.message : failure);
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md items-center px-4 py-12">
      {widget}
      <div className="sticker-card w-full p-7 space-y-6">
        <div className="text-center space-y-2">
          <img src="/brand-icon.svg" alt={brand("name")} width={56} height={56} className="mx-auto" />
          <h1 className="text-2xl font-black">
            {copy("Sign in to StickerJam")}
          </h1>
          <p className="text-xs font-medium text-[#645E78]">
            {copy("Continue with your Google account. New accounts are created automatically.")}
          </p>
          {signupBonus !== null && signupBonus > 0 && (
            <p className="inline-block rounded-full border border-[#0F766E]/25 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E]">
              {copy("{value0} welcome credits for new accounts", { value0: signupBonus })}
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
          {...preventButtonRestore}
          onClick={handleGoogleSignIn}
          disabled={!hydrated || loading}
          className="sticker-btn flex w-full items-center justify-center gap-2.5 bg-white py-3 text-sm font-extrabold text-[#1E1B2E] cursor-pointer disabled:cursor-wait disabled:opacity-60"
        >
          <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          <span>
            {loading
              ? copy("Redirecting to Google...")
              : copy("Continue with Google")}
          </span>
        </button>

        <p className="text-center text-[11px] font-medium text-[#645E78]">
          {copy("By continuing, you agree to our")}{" "}
          <Link href="/terms" className="font-bold text-[#1E1B2E] underline">
            {copy("Terms of Service")}
          </Link>{" "}
          {copy("and")}{" "}
          <Link href="/privacy" className="font-bold text-[#1E1B2E] underline">
            {copy("Privacy Policy")}
          </Link>
          {copy(".")}
        </p>
      </div>
    </div>
  );
}
