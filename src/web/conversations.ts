import type { Role } from "../studio/contracts.js";

type Draft = { text: string; search: string; top: number; reply?: string; independent: boolean };
export function conversations(feed: HTMLElement, input: HTMLTextAreaElement) {
  const picker = document.querySelector<HTMLSelectElement>("#conversation");
  const search = document.querySelector<HTMLInputElement>("#find");
  const independent = document.querySelector<HTMLInputElement>("#independent");
  const reply = document.querySelector<HTMLButtonElement>("#reply");
  if (!picker || !search || !independent || !reply) throw Error("Missing conversation controls");
  const drafts = new Map<string, Draft>();
  let view = "",
    target = "";
  const filter = (row: HTMLElement) => {
    row.hidden = !!(
      (view && !row.dataset.roles?.split(",").includes(view)) ||
      (search.value && !row.textContent?.toLowerCase().includes(search.value.toLowerCase()))
    );
  };
  function refresh() {
    for (const row of feed.querySelectorAll<HTMLElement>("article")) filter(row);
  }
  const setReply = (id: string) => {
    target = id;
    reply.hidden = !id;
  };
  reply.onclick = () => setReply("");
  search.oninput = refresh;
  picker.onchange = () => {
    drafts.set(view, {
      text: input.value,
      search: search.value,
      top: feed.scrollTop,
      reply: target,
      independent: independent.checked,
    });
    view = picker.value;
    const draft = drafts.get(view);
    input.value = draft?.text ?? "";
    search.value = draft?.search ?? "";
    independent.checked = draft?.independent ?? false;
    setReply(draft?.reply ?? "");
    refresh();
    feed.scrollTop = draft?.top ?? feed.scrollHeight;
  };
  return {
    filter,
    carryToShared() {
      if (!view) return true;
      const text = input.value;
      if (!text.trim()) {
        picker.value = "";
        picker.dispatchEvent(new Event("change"));
        return true;
      }
      const existing = drafts.get("")?.text ?? "";
      if (
        existing.trim() &&
        existing !== text &&
        !window.confirm(
          `Replace the existing Shared room draft with this message? Your ${view} draft will remain saved in its conversation.`,
        )
      )
        return false;
      const separate = independent.checked;
      const start = input.selectionStart,
        end = input.selectionEnd;
      picker.value = "";
      picker.dispatchEvent(new Event("change"));
      input.value = text;
      independent.checked = separate;
      input.setSelectionRange(start, end);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    reply(id: string) {
      setReply(id);
      input.focus();
    },
    dirty: () => !!input.value || [...drafts].some(([id, draft]) => id !== view && !!draft.text),
    current: () => view,
    acknowledge(origin: string, text: unknown) {
      if (origin === view) {
        if (input.value.trim() !== text) return;
        input.value = "";
        setReply("");
        independent.checked = false;
        return;
      }
      const draft = drafts.get(origin);
      if (draft && draft.text.trim() === text) {
        draft.text = "";
        delete draft.reply;
        draft.independent = false;
      }
    },
    reset() {
      drafts.clear();
      search.value = "";
      input.value = "";
      setReply("");
      independent.checked = false;
    },
    fields() {
      return {
        ...(view && !target ? { recipients: [view as Role] } : {}),
        ...(target ? { replyTo: target } : {}),
        ...(independent.checked ? { independent: true } : {}),
      };
    },
  };
}
