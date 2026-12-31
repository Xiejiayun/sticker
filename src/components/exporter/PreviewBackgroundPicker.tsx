import { useCopy } from "@/i18n/useCopy";

export type PreviewBg = "wechat" | "dark" | "checker" | "chat";

interface PreviewBackgroundPickerProps {
  value: PreviewBg;
  onChange: (background: PreviewBg) => void;
  layout: "toolbar" | "dialog";
}

export function PreviewBackgroundPicker({ value, onChange, layout }: PreviewBackgroundPickerProps) {
  const copy = useCopy();
  const backgrounds = [
    { id: "wechat", label: copy("Light") },
    { id: "dark", label: copy("Dark") },
    { id: "checker", label: copy("Grid") },
    { id: "chat", label: copy("Chat") },
  ] as const;

  return (
    <div
      role="group"
      aria-label={copy("Preview background")}
      className={layout === "toolbar" ? "flex flex-wrap items-center gap-1" : "grid grid-cols-4 gap-1.5"}
    >
      {backgrounds.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={`cursor-pointer rounded-lg bg-white py-1 text-[11px] font-extrabold wrap-anywhere underline-offset-2 aria-pressed:bg-[#FFF3C4] aria-pressed:underline ${
            layout === "toolbar"
              ? "border border-[#1E1B2E]/20 px-2 text-[#645E78] hover:border-[#1E1B2E] aria-pressed:border-[#1E1B2E] aria-pressed:text-[#1E1B2E]"
              : "border-2 border-[#1E1B2E]"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
