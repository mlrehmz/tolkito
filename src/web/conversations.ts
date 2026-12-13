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
    reply(id: string) {
      setReply(id);
      input.focus();
    },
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
