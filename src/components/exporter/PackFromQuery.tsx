"use client";

import { useSearchParams } from "next/navigation";
import { useCopy } from "@/i18n/useCopy";
import { PackExporter } from "./PackExporter";

export function PackFromQuery() {
  const id = useSearchParams().get("id");
  const copy = useCopy();
  if (!id) return <p role="alert">{copy("Missing pack ID")}</p>;
  return <PackExporter key={id} packId={id} />;
}
