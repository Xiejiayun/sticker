"use client";

import { useMemo } from "react";
import { useMessages } from "next-intl";
import { createCopy } from "./copy";

export function useCopy() {
  const messages = useMessages();
  return useMemo(() => createCopy(messages), [messages]);
}
