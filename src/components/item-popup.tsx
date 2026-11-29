"use client";

import { useEffect, useRef } from "react";

/**
 * The window an item opens in over the map.
 *
 * A native modal dialog, which keeps the keyboard inside it and the map
 * behind it out of reach. On a phone it rises from the foot of the screen.
 */
export function ItemPopup({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A press that starts on the text and is let go outside the window - the end
  // of a selection - is not a request to close it.
  const pressedOutside = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser can close a dialog without asking, on a second Escape. The
      // check is for the opposite case: this event arrives late, after the
      // dialog has been opened again.
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        // From inside a field, Escape leaves the field. That is also what
        // saves the tags, which closing outright would drop.
        const on = e.target as HTMLElement;
        if (on.matches("input, textarea, select")) on.blur();
        else onClose();
      }}
      onPointerDown={(e) => {
        pressedOutside.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onClose();
      }}
      className="m-auto h-fit max-h-[min(52rem,calc(100dvh-3rem))] w-[min(42rem,calc(100vw-3rem))] max-w-none flex-col overflow-hidden rounded-2xl border border-rule bg-card p-0 text-ink shadow-[0_16px_48px_rgba(0,0,0,0.24)] backdrop:bg-ink/25 open:flex max-md:mb-0 max-md:max-h-[92dvh] max-md:w-full max-md:rounded-b-none"
    >
      {children}
    </dialog>
  );
}
