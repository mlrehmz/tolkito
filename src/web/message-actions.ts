import { address } from "../agents/address.js";
import type { FeedEvent } from "../studio/contracts.js";

function action(label: string, run: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-action";
  button.textContent = label;
  button.onclick = run;
  return button;
}

export function copyAction(source: () => string) {
  const button = action("Copy", async () => {
    const text = source();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch {
      const dialog = document.createElement("dialog");
      const area = document.createElement("textarea");
      area.readOnly = true;
      area.value = text;
      area.setAttribute("aria-label", "Message text");
      dialog.append(
        "Copy the selected text with Ctrl+C or ⌘C.",
        area,
        action("Close", () => dialog.close()),
      );
      dialog.onclose = () => dialog.remove();
      document.body.append(dialog);
      dialog.showModal();
      area.select();
    }
    window.setTimeout(() => {
      button.textContent = "Copy";
    }, 1400);
  });
  button.setAttribute("aria-live", "polite");
  return button;
}

export function messageEditor(send: (data: Record<string, unknown>) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "message-editor";
  dialog.setAttribute("aria-label", "Revise your message");
  const title = document.createElement("h2"),
    input = document.createElement("textarea"),
    status = document.createElement("p"),
    controls = document.createElement("div");
  input.dir = "auto";
  input.rows = 6;
  input.setAttribute("aria-label", "Edit message");
  status.setAttribute("role", "status");
  let source: FeedEvent | undefined;
  const cancel = action("Cancel", () => dialog.close());
  const save = action("Send revision", () => {
    const text = input.value.trim();
    if (!source || !text || text === source.text) {
      status.textContent = "Change the message before saving.";
      return;
    }
    const note = source.type === "message";
    if (!note && text.includes("@")) {
      const route = address(text);
      if (
        !route ||
        (route.trigger === "mention" &&
          route.recipients.some((role) => !source?.recipients?.includes(role)))
      ) {
        status.textContent =
          "Keep the original recipients or start a new message to invite different agents.";
        return;
      }
    }
    send(
      note
        ? { op: "post", text, revisionOf: source.event }
        : {
            op: "send",
            revisionOf: source.event,
            text,
            ...(source.recipients ? { recipients: source.recipients } : {}),
            ...(source.replyTo ? { replyTo: source.replyTo } : {}),
            ...(source.independent ? { independent: true } : {}),
          },
    );
  });
  save.classList.add("primary");
  controls.className = "controls";
  controls.append(cancel, save);
  dialog.append(title, input, status, controls);
  document.body.append(dialog);
  dialog.oncancel = (event) => {
    if (save.disabled) event.preventDefault();
  };
  dialog.onclose = () => {
    source = undefined;
    input.value = "";
  };
  function lock(value: boolean) {
    cancel.disabled = save.disabled = input.disabled = value;
  }
  return {
    button(event: FeedEvent, independent: () => boolean | undefined) {
      return action("Edit", () => {
        source = { ...event, independent: event.independent ?? independent() ?? !!event.replyTo };
        const note = event.type === "message";
        title.textContent = note
          ? "Edit note"
          : `Edit message to ${event.recipients?.join(", ") || "Writer"}`;
        save.textContent = note ? "Save revision" : "Send revision";
        input.value = event.text ?? "";
        status.textContent = note
          ? "Save a new local note. The original stays in history."
          : "Send to the same recipients. Earlier messages and replies stay in history.";
        dialog.showModal();
        input.focus();
      });
    },
    dirty: () => dialog.open && input.value !== source?.text,
    busy: () => {
      lock(true);
      status.textContent = "Saving revision…";
    },
    failed: (message: string) => {
      lock(false);
      status.textContent = message;
    },
    close: () => {
      lock(false);
      dialog.close();
    },
  };
}
