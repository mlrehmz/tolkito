import type { InferenceView } from "../inference/runtime.js";

type Transfer = { id: string; preview: string };
/** Local approval reads never contact a provider. The service consumes a one-request decision. */
export function bindTransfers(json: (path: string, data?: unknown) => Promise<Response>) {
  function node<T extends HTMLElement = HTMLElement>(id: string) {
    const value = document.getElementById(id);
    if (!value) throw Error(`Missing transfer control: ${id}`);
    return value as T;
  }
  const dialog = node<HTMLDialogElement>("transferDialog"),
    alert = node("transferAlert"),
    feedback = node("transferFeedback"),
    approve = node<HTMLButtonElement>("approveTransfer"),
    decline = node<HTMLButtonElement>("declineTransfer");
  let current: Transfer | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    epoch = 0,
    active = false,
    busy = false,
    dismissed = "",
    decided = "";
  function close() {
    dialog.close();
  }
  node("closeTransfer").onclick = () => {
    dismissed = current?.id ?? "";
    close();
  };
  dialog.addEventListener("cancel", () => {
    dismissed = current?.id ?? "";
  });
  function show() {
    if (current && !dialog.open && !document.querySelector("dialog[open]")) dialog.showModal();
  }
  node("reviewTransfer").onclick = show;
  function render(transfer: Transfer | undefined) {
    if (transfer?.id === decided) transfer = undefined;
    if (!transfer) {
      current = undefined;
      alert.hidden = true;
      close();
      return;
    }
    if (current?.id !== transfer.id) {
      dismissed = "";
      feedback.textContent = "";
      current = transfer;
      let preview: Record<string, unknown> = {};
      try {
        preview = JSON.parse(transfer.preview) as Record<string, unknown>;
      } catch {
        /* exact preview remains available */
      }
      node("transferDestination").textContent =
        `Destination · ${String(preview.provider ?? "selected provider")} · ${String(preview.model ?? "selected model")}`;
      const text = typeof preview.text === "string" ? preview.text : transfer.preview;
      node("transferExcerpt").textContent =
        text.length > 800 ? `${text.slice(0, 800)}…\nFull text is available below.` : text;
      node("transferPreview").textContent = transfer.preview;
    }
    alert.hidden = false;
    if (dismissed !== transfer.id) show();
  }
  async function poll(version: number) {
    try {
      const res = await json("/inference", { action: "status" });
      if (!active || version !== epoch) return;
      if (res.status === 404 || res.status === 403) {
        stop();
        return;
      }
      if (!res.ok) throw Error();
      const view = (await res.json()) as InferenceView;
      if (!active || version !== epoch) return;
      render(view.runtime.transfer);
    } catch {
      if (active && version === epoch)
        feedback.textContent =
          "Connection lost. This request has not been approved. Reconnect before deciding.";
    }
    if (active && version === epoch) timer = setTimeout(() => void poll(version), 750);
  }
  async function decide(allow: boolean) {
    if (!current || busy) return;
    const id = current.id;
    busy = true;
    approve.disabled = decline.disabled = true;
    feedback.textContent = "Saving your decision…";
    try {
      const res = await json("/inference", {
        action: allow ? "approveTransfer" : "declineTransfer",
        id,
        confirm: true,
      });
      if (!res.ok) throw Error();
      const view = (await res.json()) as InferenceView;
      if (view.error) {
        feedback.textContent = view.error;
        return;
      }
      decided = id;
      if (current?.id === id) render(undefined);
    } catch {
      feedback.textContent =
        "Decision could not be confirmed. Check the request before trying again.";
    } finally {
      busy = false;
      approve.disabled = decline.disabled = false;
    }
  }
  approve.onclick = () => void decide(true);
  decline.onclick = () => void decide(false);
  function stop() {
    active = false;
    ++epoch;
    if (timer) clearTimeout(timer);
    timer = undefined;
    render(undefined);
  }
  return {
    start() {
      stop();
      active = true;
      void poll(epoch);
    },
    stop,
  };
}
