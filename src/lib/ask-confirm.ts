/**
 * "Are you sure?", asked in a window of the app's own.
 *
 * Not window.confirm: some browsers built into other programs, and any browser
 * told to stop a page's dialogs, answer it "no" without showing anything. Every
 * button behind it then does nothing at all, with nothing to say why.
 *
 * Built straight on the DOM so that it can be awaited from any handler, and
 * as a modal dialog so that it opens above one that is already open.
 */
export function askConfirm(
  message: string,
  {
    ok = "OK",
    danger = false,
  }: { ok?: string; danger?: boolean } = {}
): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Please confirm");
    dialog.className =
      "m-auto w-[min(26rem,calc(100vw-2rem))] max-w-none flex-col gap-4 rounded-2xl border border-rule bg-card p-5 text-ink shadow-[0_16px_48px_rgba(0,0,0,0.24)] backdrop:bg-ink/25 open:flex";

    const text = document.createElement("p");
    text.textContent = message;
    // Each line takes its own direction: a Hebrew name inside an English
    // question should not rearrange the question.
    text.style.unicodeBidi = "plaintext";
    text.className = "whitespace-pre-line text-[14px] leading-relaxed";

    const row = document.createElement("div");
    row.className = "flex justify-end gap-2";

    const button = (label: string, className: string, answer: boolean) => {
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = label;
      el.className = `press rounded-lg px-4 py-2 text-[14px] ${className}`;
      el.addEventListener("click", () => finish(answer));
      row.appendChild(el);
      return el;
    };

    let done = false;
    const finish = (answer: boolean) => {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve(answer);
    };

    const cancel = button("Cancel", "border border-rule text-ink-secondary", false);
    button(
      ok,
      danger
        ? "bg-red-600 font-medium text-white"
        : "bg-ink font-medium text-white",
      true
    );

    // Escape is answered here and goes no further. Left to the browser, one
    // press can close this and the dialog underneath it together.
    dialog.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    });
    // Anything else that closes it is "no" as well.
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    dialog.addEventListener("close", () => finish(false));

    dialog.append(text, row);
    document.body.appendChild(dialog);
    dialog.showModal();
    // The harmless answer is the one a stray Enter gives.
    cancel.focus();
  });
}
