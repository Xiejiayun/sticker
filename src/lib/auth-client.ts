"use client";

import { createAuthClient } from "better-auth/react";

const authBaseURL =
  typeof window !== "undefined" ? "" : process.env.NEXT_PUBLIC_APP_URL || "";

export const authClient = createAuthClient({
  baseURL: authBaseURL,
  // AuthForm must check that the request is still current before navigating.
  // The built-in redirect plugin runs before signIn.social resolves.
  disableDefaultFetchPlugins: true,
});

export const { useSession, signIn, signOut } = authClient;
