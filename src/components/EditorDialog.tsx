"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";

type EditorDialogProps = Pick<
  ComponentProps<"dialog">,
  "aria-label" | "aria-labelledby" | "children" | "className" | "onKeyDown"
> & {
  onClose: () => void;
};

export function EditorDialog({ children, className, onClose, ...props }: EditorDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    // Open once per mount so updates to the editor never reset focus or scroll.
    panel.showModal();
    panel.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    return () => panel.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      {...props}
      className={`editor-dialog fixed inset-0 m-0 h-full max-h-none w-full max-w-none items-center justify-center border-0 text-ink backdrop-blur-[2px] backdrop:bg-transparent open:flex ${className}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
