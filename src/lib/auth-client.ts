"use client";

import { createAuthClient } from "better-auth/react";

const authBaseURL =
  typeof window !== "undefined" ? "" : process.env.NEXT_PUBLIC_APP_URL || "";

export const authClient = createAuthClient({
  baseURL: authBaseURL,
});

export const { useSession, signIn, signOut } = authClient;
