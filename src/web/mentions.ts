import type { Role } from "../agents/index.js";

import { type Agent, agents } from "../agents/team.js";

export { agents };

type Token = Readonly<{ name: string; start: number; end: number }>;
type Context = Readonly<{ replyTo?: () => string | undefined }>;

const names = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent.name]));
// A mention starts at a word boundary, so ordinary email addresses stay inert.
const addressPattern = /(?<![\p{L}\p{N}_@+-])@([\p{L}\p{N}_-]*)/gu;

function tokens(value: string): Token[] {
  return [...value.matchAll(addressPattern)].map((match) => ({
    name: match[1] ?? "",
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}
export function mentionedRoles(value: string): Role[] {
  const result: Role[] = [];
  for (const token of tokens(value)) {
    const role = names.get(token.name.toLowerCase());
    if (role && !result.includes(role)) result.push(role);
  }
  return result;
}
function roles(value: string | undefined): Role[] {
  return (value ?? "").split(",").flatMap((name) => {
    const role = names.get(name.trim().toLowerCase());
    return role ? [role] : [];
  });
}

/** Suggestions enhance the native textarea; drafts remain plain, inert text. */
export function agentMentions(input: HTMLTextAreaElement, context: Context = {}) {
  const container = document.createElement("div");
  container.className = "mention-interface";
  const status = document.createElement("p");
  status.className = "mention-status";
  status.id = `mention-status-${crypto.randomUUID()}`;
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.hidden = true;
  const recipients = document.createElement("ul");
  recipients.className = "mention-recipients";
  recipients.setAttribute("aria-label", "Addressed agents");
  recipients.hidden = true;
  const popup = document.createElement("div");
  popup.className = "mention-popup";
  popup.id = `mention-popup-${crypto.randomUUID()}`;
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "Available agents");
  popup.hidden = true;
  container.append(status, recipients, popup);
  input.after(container);
  if (input.closest("#workspace")) {
    const wrap = document.createElement("div"),
      mirror = document.createElement("div");
    wrap.className = "typing";
    mirror.className = "mirror";
    mirror.setAttribute("aria-hidden", "true");
    input.before(wrap);
    wrap.append(mirror, input);
    const paint = () => {
      mirror.textContent = input.value;
      markMentions(mirror);
      mirror.scrollTop = input.scrollTop;
    };
    input.addEventListener("input", paint);
    input.addEventListener("scroll", paint);
    new MutationObserver(paint).observe(input, {
      attributes: true,
      attributeFilter: ["placeholder"],
    });
    input.addEventListener("change", paint);
  }
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-controls", popup.id);
  input.setAttribute(
    "aria-describedby",
    [input.getAttribute("aria-describedby"), status.id].filter(Boolean).join(" "),
  );
  input.setAttribute("aria-expanded", "false");

  let active = -1;
  let options: Agent[] = [];
  let dismissed = false;
  let queryKey = "";
  let replyRoles: Role[] = [];
  const replyTargets = new Map<string, Role[]>();
  const conversation = document.querySelector<HTMLSelectElement>("#conversation");

  function currentToken(): (Token & { query: string }) | undefined {
    if (input.selectionStart !== input.selectionEnd) return;
    const cursor = input.selectionStart;
    const token = tokens(input.value).find((item) => item.start < cursor && item.end >= cursor);
    if (!token) return;
    return { ...token, query: input.value.slice(token.start + 1, cursor) };
  }
  function violation(editing?: Token): string | undefined {
    const unresolved = tokens(input.value).find(
      (token) => token.start !== editing?.start && !names.has(token.name.toLowerCase()),
    );
    if (unresolved)
      return unresolved.name
        ? `Unknown agent @${unresolved.name}. Choose a listed agent or remove the mention.`
        : "Choose a listed agent after @ or remove the mention.";
    const addressed = mentionedRoles(input.value);
    const target = context.replyTo?.();
    const replying = context.replyTo
      ? target
        ? (replyTargets.get(target) ?? [])
        : []
      : replyRoles;
    const outsideReply = addressed.filter((role) => !replying.includes(role));
    if (replying.length && outsideReply.length)
      return `This reply is addressed to ${replying.join(", ")}. Clear reply before addressing ${outsideReply.join(", ")}.`;
    const outsideConversation = addressed.filter((role) => role !== conversation?.value);
    if (conversation?.value && outsideConversation.length)
      return `This conversation is filtered to ${conversation.value}. Switch to Shared room to address ${outsideConversation.join(", ")}.`;
    return undefined;
  }
  function setStatus(message: string, invalid = false) {
    status.textContent = message;
    status.hidden = !message;
    status.dataset.state = invalid ? "invalid" : "ready";
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  function selectOption() {
    for (const [index, option] of [
      ...popup.querySelectorAll<HTMLElement>("[role=option]"),
    ].entries())
      option.setAttribute("aria-selected", String(index === active));
    if (active >= 0 && options[active])
      input.setAttribute("aria-activedescendant", `${popup.id}-option-${active}`);
    else input.removeAttribute("aria-activedescendant");
  }
  function close() {
    popup.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function renderOptions(query: string) {
    const search = query.toLowerCase();
    const named = agents.filter((agent) =>
      `${agent.name} ${agent.identity}`.toLowerCase().includes(search),
    );
    options = named.length
      ? named
      : agents.filter((agent) => agent.description.toLowerCase().includes(search));
    popup.replaceChildren();
    for (const [index, agent] of options.entries()) {
      const option = document.createElement("div");
      option.className = "mention-option";
      option.id = `${popup.id}-option-${index}`;
      option.setAttribute("role", "option");
      option.dataset.agent = agent.name;
      for (const [tag, className, text] of [
        ["span", "mention-agent-name", agent.name],
        ["small", "mention-agent-id", agent.identity],
        ["small", "mention-agent-description", agent.description],
      ] as const) {
        const label = document.createElement(tag);
        label.className = className;
        label.textContent = text;
        option.append(label);
      }
      option.addEventListener("click", () => choose(index));
      popup.append(option);
    }
    if (!options.length) {
      const empty = document.createElement("div");
      empty.className = "mention-empty";
      empty.textContent = `No agents match @${query}.`;
      popup.append(empty);
    }
    selectOption();
  }
  function renderRecipients() {
    recipients.replaceChildren();
    for (const role of mentionedRoles(input.value)) {
      const agent = agents.find((item) => item.name === role);
      if (!agent) continue;
      const chip = document.createElement("li");
      chip.className = "mention-chip";
      chip.dataset.agent = role;
      const label = document.createElement("span");
      label.textContent = `${agent.name} · ${agent.identity}`;
      const remove = document.createElement("button");
      remove.className = "mention-remove";
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove ${agent.name}`);
      remove.addEventListener("click", () => removeRecipient(role));
      chip.append(label, remove);
      recipients.append(chip);
    }
    recipients.hidden = !recipients.childElementCount;
  }
  function refresh() {
    renderRecipients();
    const token = currentToken();
    if (token && !dismissed && document.activeElement === input) {
      const key = `${token.start}:${token.query}`;
      if (key !== queryKey) active = -1;
      queryKey = key;
      renderOptions(token.query);
      popup.hidden = false;
      input.setAttribute("aria-expanded", "true");
    } else close();
    const message = violation(!popup.hidden && options.length ? token : undefined);
    setStatus(
      message ??
        (!popup.hidden
          ? "Choose an agent with the arrow keys or click. Press Escape to close suggestions."
          : ""),
      !!message,
    );
  }
  function removeRecipient(role: Role) {
    const cursor = input.selectionStart;
    let nextCursor = cursor;
    for (const token of tokens(input.value).reverse()) {
      if (names.get(token.name.toLowerCase()) !== role) continue;
      input.setRangeText("", token.start, token.end, "preserve");
      nextCursor -= Math.max(0, Math.min(cursor, token.end) - token.start);
    }
    input.setSelectionRange(Math.max(0, nextCursor), Math.max(0, nextCursor));
    input.focus();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function choose(index: number) {
    const agent = options[index];
    const token = currentToken();
    if (!agent || !token) return;
    const after = input.value.slice(token.end);
    const separator = !after || /^[\p{L}\p{N}_@]/u.test(after) ? " " : "";
    input.setRangeText(`@${agent.name}${separator}`, token.start, token.end, "end");
    input.focus();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    dismissed = true;
    active = -1;
    refresh();
  }
  input.addEventListener("input", () => {
    dismissed = false;
    refresh();
  });
  input.addEventListener("focus", refresh);
  input.addEventListener("blur", () => {
    close();
    const message = violation();
    setStatus(message ?? "", !!message);
  });
  input.addEventListener("select", refresh);
  input.addEventListener("click", () => {
    dismissed = false;
    refresh();
  });
  input.addEventListener("keyup", (event) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      dismissed = false;
      refresh();
    }
  });
  input.addEventListener(
    "keydown",
    (event) => {
      if (popup.hidden || event.isComposing || event.ctrlKey || event.metaKey || event.altKey)
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismissed = true;
        close();
        refresh();
        return;
      }
      if (!options.length || event.shiftKey) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopImmediatePropagation();
        const step = event.key === "ArrowDown" ? 1 : -1;
        active =
          active < 0
            ? step > 0
              ? 0
              : options.length - 1
            : (active + step + options.length) % options.length;
        selectOption();
      } else if (event.key === "Enter" || (event.key === "Tab" && active >= 0)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(Math.max(active, 0));
      }
    },
    true,
  );
  popup.addEventListener("mousedown", (event) => event.preventDefault());
  conversation?.addEventListener("change", refresh);
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button?.id === "reply") {
      replyRoles = [];
      refresh();
    } else if (button?.closest("#feed") && button.textContent?.trim() === "Reply") {
      replyRoles = roles(button.closest<HTMLElement>("article")?.dataset.roles);
      const target = context.replyTo?.();
      if (target) replyTargets.set(target, replyRoles);
      refresh();
    }
  });
  function reset() {
    dismissed = false;
    active = -1;
    queryKey = "";
    if (document.querySelector<HTMLButtonElement>("#reply")?.hidden) replyRoles = [];
    refresh();
  }
  refresh();
  return { recipients: () => mentionedRoles(input.value), validation: () => violation(), reset };
}
export function markMentions(line: HTMLElement) {
  const value = line.textContent ?? "";
  const matches = tokens(value).filter((t) => names.has(t.name.toLowerCase()));
  if (!matches.length) return;
  line.replaceChildren();
  let offset = 0;
  for (const token of matches) {
    const mark = document.createElement("mark");
    mark.textContent = value.slice(token.start, token.end);
    mark.dataset.agent = names.get(token.name.toLowerCase()) ?? "";
    line.append(value.slice(offset, token.start), mark);
    offset = token.end;
  }
  line.append(value.slice(offset));
}
