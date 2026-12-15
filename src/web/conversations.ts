import type { Role } from "../studio/contracts.js";

type Reply = { id: string; role: Role };
type Draft = { text: string; search: string; top: number; reply?: Reply; independent: boolean };
export function conversations(feed: HTMLElement, input: HTMLTextAreaElement) {
  const picker = document.querySelector<HTMLSelectElement>("#conversation");
  const search = document.querySelector<HTMLInputElement>("#find");
  const independent = document.querySelector<HTMLInputElement>("#independent");
  const reply = document.querySelector<HTMLButtonElement>("#reply");
  if (!picker || !search || !independent || !reply) throw Error("Missing conversation controls");
  const drafts = new Map<string, Draft>();
  let view = "";
  let target: Reply | undefined;
  let recent: { role: Role; id?: string } | undefined;
  const filter = (row: HTMLElement) => {
    row.hidden = !!(
      (view && !row.dataset.roles?.split(",").includes(view)) ||
      (search.value && !row.textContent?.toLowerCase().includes(search.value.toLowerCase()))
    );
  };
  function refresh() {
    for (const row of feed.querySelectorAll<HTMLElement>("article")) filter(row);
  }
  const setReply = (value?: Reply) => {
    target = value;
    reply.hidden = !value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  reply.onclick = () => setReply();
  search.oninput = refresh;
  picker.onchange = () => {
    drafts.set(view, {
      text: input.value,
      search: search.value,
      top: feed.scrollTop,
      ...(target ? { reply: target } : {}),
      independent: independent.checked,
    });
    view = picker.value;
    const draft = drafts.get(view);
    input.value = draft?.text ?? "";
    search.value = draft?.search ?? "";
    independent.checked = draft?.independent ?? false;
    setReply(draft?.reply);
    refresh();
    feed.scrollTop = draft?.top ?? feed.scrollHeight;
  };
  return {
    remember(value?: typeof recent) {
      recent = value;
    },
    recipient: () => recent?.role,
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
    reply(id: string, role: Role) {
      setReply({ id, role });
      input.focus();
    },
    replyRole: () => target?.role,
    dirty: () => !!input.value || [...drafts].some(([id, draft]) => id !== view && !!draft.text),
    current: () => view,
    acknowledge(origin: string, text: unknown) {
      if (origin === view) {
        if (input.value.trim() !== text) return;
        input.value = "";
        setReply();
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
      recent = undefined;
      drafts.clear();
      search.value = "";
      input.value = "";
      setReply();
      independent.checked = false;
    },
    fields() {
      const recipient = view || recent?.role;
      const follow =
        !target &&
        recent &&
        recipient === recent.role &&
        !independent.checked &&
        /^(?:and what|what next|continue|go on|finish it)[?!. ]*$/i.test(input.value.trim());
      return {
        ...(recipient && !target ? { recipients: [recipient as Role] } : {}),
        ...(follow && recent?.id ? { replyTo: recent.id } : {}),
        ...(target ? { replyTo: target.id } : {}),
        ...(independent.checked ? { independent: true } : {}),
      };
    },
  };
}
