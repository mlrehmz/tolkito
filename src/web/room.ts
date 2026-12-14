import type { FeedEvent, Result, Scope } from "../studio/contracts.js";
import { conversations } from "./conversations.js";
import { directionControls } from "./direction.js";
import { evaluationControls } from "./evaluation.js";
import { evolutionControls } from "./evolution.js";
import { inspector } from "./inspector.js";
import { bindLayout } from "./layout.js";
import { memoryControls } from "./memory.js";
import { scriptControls } from "./script.js";
import { follow } from "./stream.js";

/** Native DOM view. All text, including model output, is inert. */
function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing room element: ${id}`);
  return node as T;
}
const view = {
  access: element("access"),
  workspace: element("workspace"),
  connect: element<HTMLFormElement>("connectForm"),
  code: element<HTMLInputElement>("bootstrap"),
  accessNotice: element("accessNotice"),
  feed: element("feed"),
  notice: element("notice"),
  latest: element<HTMLButtonElement>("latest"),
  composer: element<HTMLFormElement>("composer"),
  input: element<HTMLTextAreaElement>("direction"),
  mode: element<HTMLSelectElement>("mode"),
  send: element<HTMLButtonElement>("send"),
  stop: element<HTMLButtonElement>("stop"),
  queue: element<HTMLButtonElement>("queue"),
  reconnect: element<HTMLButtonElement>("reconnect"),
  output: element("output"),
  outputState: element("outputState"),
  writerState: element("writerState"),
};
const chat = conversations(view.feed, view.input);
const evidence = inspector();
const studioDirection = directionControls(element("studioDirection"), (action) =>
  submit({ op: "direct", action }),
);
const memory = memoryControls(element("memory"), (action) => submit({ op: "memory", action }));
const script = scriptControls(
  element("script"),
  (action) => submit({ op: "script", action }),
  (text, replyTo) => submit({ op: "send", recipients: ["Editor"], text, replyTo }),
  async (revision) => {
    if (!scope || !connected || saving || pending) return;
    try {
      const result = await command({ op: "export", scope, revision });
      if (result.kind === "export") return result.text;
    } catch {
      offline();
    }
  },
);
const evaluation = evaluationControls(
  element<HTMLDialogElement>("evaluation"),
  (action) => submit({ op: "evaluate", action }),
  (id) => submit({ op: "evolve", action: { kind: "dispose", id } }),
  async (query) => {
    if (!scope || !connected || saving || pending) return;
    return command({ ...query, scope });
  },
);
const evolution = evolutionControls(
  element("evolution"),
  (action) => submit({ op: "evolve", action }),
  async () => {
    if (!scope || !connected || saving || pending) return;
    const result = await command({ op: "experiments", scope });
    if (result.kind === "experiments") return result.view;
  },
  evaluation.launch,
  evaluation.releases,
);
let pendingView = "";
type Turn = {
  row: HTMLElement;
  text: HTMLElement;
  state: HTMLElement;
  controls: HTMLElement;
  phase: string;
  attempt?: string;
  value: string;
};
const turns = new Map<string, Turn>();
const messages = new Map<string, HTMLElement>();
let csrf = "",
  scope: Scope | undefined,
  cursor = 0,
  head = 0;
let connected = false,
  saving = false,
  latestTask = "",
  activeTask = "";
let pending: Record<string, unknown> | undefined;
let subscription: AbortController | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let syncing = false;
let replayHead = 0;
let memoryPending = 0;
let scriptPending = 0;
let trial = "";
let writerAvailable = false;
const phases: Record<string, string> = {
  queued: "Queued",
  running: "Generating · committed text",
  completed: "Saved",
  stopping: "Stopping · awaiting provider termination",
  interrupted: "Interrupted",
  uncertain: "Uncertain · provider termination unconfirmed",
  held: "On hold · choose Resume to continue",
  cancelled: "Cancelled",
  stale: "Outdated · direction changed",
  blocked: "Blocked · review context",
  paused: "Paused",
  resumed: "Queued",
};
function announce(message: string) {
  if (view.notice.textContent !== message) view.notice.textContent = message;
}
let readOnly = false;
let queuePaused = false;
view.queue.onclick = () => void submit({ op: queuePaused ? "resumeRoom" : "pauseRoom" });
function controls() {
  studioDirection.available(!readOnly && connected && !saving && !pending);
  memory.available(!readOnly && connected && !saving && !pending && cursor >= memoryPending);
  const scriptReady = connected && !saving && !pending && cursor >= scriptPending;
  script.available(!readOnly && scriptReady, scriptReady);
  evolution.available(
    !readOnly && connected && !saving && !pending,
    connected && !saving && !pending,
  );
  view.queue.hidden = !writerAvailable;
  view.queue.disabled = !connected || saving || !!pending;
  view.queue.textContent = queuePaused ? "Resume queue" : "Pause queue";
  const tasks = [...turns.entries()]
    .reverse()
    .filter(([, item]) => !chat.current() || item.row.dataset.roles === chat.current());
  activeTask =
    (tasks.find(([, task]) => ["running", "stopping"].includes(task.phase)) ??
      tasks.find(([, task]) => ["queued", "resumed"].includes(task.phase)))?.[0] ?? "";
  view.composer.hidden = readOnly;
  view.stop.hidden = readOnly;
  view.send.disabled = readOnly || !connected || saving || !!pending;
  view.stop.disabled = !connected || !activeTask || saving || !!pending;
  view.reconnect.hidden = connected;
  view.writerState.textContent = connected
    ? writerAvailable
      ? activeTask
        ? trial
          ? "Check terminal · hosted turn"
          : "Working"
        : "Ready"
      : "Notes only · no agent replies"
    : "Offline";
  if (readOnly) view.writerState.textContent = "Read-only image";
  else if (queuePaused) view.writerState.textContent = "Queue paused";
}
element("conversation").addEventListener("change", () => {
  controls();
  const last = [...turns.entries()]
    .reverse()
    .find(([, item]) => !chat.current() || item.row.dataset.roles === chat.current());
  latestTask = activeTask || last?.[0] || "";
  const item = turns.get(latestTask);
  view.output.textContent = item
    ? item.value || "Waiting for committed text…"
    : "No turns in this conversation.";
  view.outputState.textContent = item?.state.textContent ?? "No turn yet";
});
function offline(message = "Offline · saved text retained; running work may continue") {
  connected = false;
  announce(message);
  controls();
}
function following() {
  return view.feed.scrollHeight - view.feed.scrollTop - view.feed.clientHeight < 40;
}
function bottom() {
  view.feed.scrollTop = view.feed.scrollHeight;
  view.latest.hidden = true;
}
function update(change: () => void) {
  const pinned = following(),
    top = view.feed.scrollTop;
  change();
  if (pinned) bottom();
  else {
    view.feed.scrollTop = top;
    view.latest.hidden = false;
  }
}
function row(name: string, text: string, id: string) {
  const article = document.createElement("article");
  article.dataset.event = id;
  const badge = document.createElement("span");
  badge.className = "avatar";
  badge.textContent = name[0] ?? "";
  badge.setAttribute("aria-hidden", "true");
  const content = document.createElement("div");
  content.className = "message";
  const author = document.createElement("b");
  author.textContent = name;
  const line = document.createElement("p");
  line.className = "speech";
  line.dir = "auto";
  line.textContent = text;
  content.append(author, line);
  article.append(badge, content);
  view.feed.append(article);
  return { article, content, line };
}
function turn(task: string, role = "Writer"): Turn {
  const existing = turns.get(task);
  if (existing) return existing;
  const item = row(role, "", task);
  item.article.dataset.task = task;
  item.article.dataset.roles = role;
  const state = document.createElement("small"),
    buttons = document.createElement("div");
  state.className = "turn-state";
  buttons.className = "task-controls";
  item.content.append(state, buttons);
  const created = {
    row: item.article,
    text: item.line,
    state,
    controls: buttons,
    phase: "queued",
    value: "",
  };
  turns.set(task, created);
  return created;
}
function taskControls(task: string, item: Turn) {
  item.controls.replaceChildren();
  if (readOnly) return;
  const add = (label: string, op: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (op === "resume" && task.startsWith("studio-") && item.attempt) {
      button.disabled = true;
      button.title = "This studio attempt has run. Assign a new plan to continue.";
    }
    button.onclick = () => {
      if (op === "steer") {
        const text = view.input.value.trim();
        if (!text) {
          announce("Type a replacement direction first");
          view.input.focus();
          return;
        }
        void submit({ op, task, text });
        return;
      }
      if (
        op === "confirm" &&
        !window.confirm(
          "Verify the previous provider has stopped. An outstanding stop, pause or cancellation will be kept. Otherwise another attempt starts and may duplicate work or charges. Continue?",
        )
      )
        return;
      void submit({ op, task });
    };
    item.controls.append(button);
  };
  if (["queued", "running", "resumed"].includes(item.phase)) {
    add("Pause", "pause");
    if (!task.startsWith("studio-")) add("Redirect", "steer");
    add("Cancel", "cancel");
  }
  if (["held", "paused", "interrupted"].includes(item.phase)) {
    add("Resume", "resume");
    add("Cancel", "cancel");
  }
  if (item.phase === "uncertain") {
    add("Resolve uncertainty…", "confirm");
  }
}
/** Cursor advances only after an event is applied, never from a command receipt. */
function apply(event: FeedEvent) {
  if (!Number.isSafeInteger(event.cursor) || event.cursor <= cursor) return;
  if (
    (event.type === "memory" ||
      (event.type === "stale" && event.trigger === "reference approval expired")) &&
    event.cursor > replayHead
  ) {
    connected = false;
    resetProjection();
    controls();
    void connect(false);
    return;
  }
  if (event.direction) studioDirection.observe(event.direction);
  if (event.memory) memory.observe(event.memory);
  script.observe(event);
  evolution.observe(event);
  if (event.type === "roomPaused" || event.type === "roomResumed") {
    queuePaused = event.type === "roomPaused";
    announce(queuePaused ? "Queue paused · current work may continue" : "Queue resumed");
  }
  update(() => {
    if (
      event.type === "message" ||
      event.type === "resolve" ||
      event.type === "issue" ||
      event.type === "similarity" ||
      (event.type === "queued" && event.text !== undefined) ||
      (event.text && ["stopping", "interrupted"].includes(event.type))
    ) {
      if (!messages.has(event.event)) {
        const studio = event.sender === "system" || event.type === "similarity";
        const item = row(
          studio
            ? event.recipients
              ? `Studio → ${event.recipients.join(", ")}`
              : "Studio"
            : event.recipients
              ? `You → ${event.recipients.join(", ")}`
              : "You",
          event.type === "similarity"
            ? "Similar wording · review this contribution. Work continues within the existing limits."
            : studio && event.type === "queued"
              ? `Scheduled · ${event.trigger ?? "contribution"}`
              : (event.text ?? ""),
          event.event,
        );
        item.article.dataset.roles = event.recipients?.join(",") ?? event.role ?? "";
        chat.filter(item.article);
        item.article.classList.add(studio ? "studio-message" : "creator");
        messages.set(event.event, item.article);
      }
    }
    if (event.type === "deleted") {
      const target = event.task ?? event.event;
      messages.get(target)?.remove();
      messages.delete(target);
      turns.get(target)?.row.remove();
      turns.delete(target);
      if (latestTask === target) {
        latestTask = "";
        view.output.textContent = "Turn removed.";
        view.outputState.textContent = "Deleted";
      }
    } else if (event.task && event.type !== "message") {
      const item = turn(event.task, event.role);
      if (event.type === "running" && event.attempt) {
        if (item.attempt && item.attempt !== event.attempt && item.value) {
          const label = document.createElement("small");
          label.textContent = "Previous attempt · retained partial text";
          item.text.before(label);
          const next = document.createElement("p");
          next.className = "speech";
          next.dir = "auto";
          item.state.before(next);
          item.text = next;
          item.value = "";
        }
        item.attempt = event.attempt;
      }
      if (event.type === "batch") {
        item.value += event.text ?? "";
        item.text.textContent = item.value;
      } else if (phases[event.type]) {
        item.phase = event.type;
        const retained = item.value && ["interrupted", "cancelled"].includes(event.type);
        item.state.textContent =
          (event.type === "blocked" && event.trigger
            ? `Blocked · ${event.trigger}`
            : (phases[event.type] ?? event.type)) + (retained ? " · partial text retained" : "");
        taskControls(event.task, item);
        if (["queued", "running", "stopping", "resumed"].includes(event.type))
          activeTask = event.task;
        else if (activeTask === event.task) activeTask = "";
        if (!syncing && !readOnly && (!chat.current() || item.row.dataset.roles === chat.current()))
          announce(
            event.task !== latestTask && latestTask
              ? `Other turn · ${item.state.textContent}`
              : item.state.textContent,
          );
      }
      if (
        (!chat.current() || item.row.dataset.roles === chat.current()) &&
        (event.type === "running" ||
          !latestTask ||
          (event.type === "queued" &&
            !["running", "stopping"].includes(turns.get(latestTask)?.phase ?? "")))
      )
        latestTask = event.task;
      if (latestTask === event.task) {
        view.output.textContent = item.value || "Waiting for committed text…";
        view.outputState.textContent = item.state.textContent;
      }
    }
  });
  const article = event.task ? turns.get(event.task)?.row : undefined;
  evidence.observe(event, article);
  if (article) {
    if (event.type === "completed" && writerAvailable) {
      const reply = document.createElement("button");
      reply.type = "button";
      reply.textContent = "Reply";
      reply.onclick = () => {
        view.mode.value = "send";
        chat.reply(event.event);
      };
      article.querySelector(".message")?.append(reply);
    }
    chat.filter(article);
  }
  cursor = event.cursor;
  head = Math.max(head, cursor);
  controls();
}
async function json(path: string, data?: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify(data ?? {}),
  });
}
async function command(data: unknown): Promise<Result> {
  const response = await json("/api", data);
  const result = (await response.json()) as Result;
  if (response.status === 403) throw new Error("denied");
  return result;
}
async function submit(payload?: Record<string, unknown>) {
  if (readOnly || !scope || saving || !connected) return;
  if (!pending && payload) pendingView = chat.current();
  if (!pending && payload) pending = { ...payload, scope, id: crypto.randomUUID(), expected: head };
  if (!pending) return;
  saving = true;
  const operation = pending.op;
  announce(
    operation === "stop"
      ? "Stop requested · saving request; provider may still be running"
      : "Saving…",
  );
  controls();
  try {
    const result = await command(pending);
    if (result.kind === "receipt") {
      head = Math.max(head, result.cursor);
      if (operation === "evolve") evolution.settled(true);
      if (operation === "memory") memoryPending = Math.max(memoryPending, result.cursor);
      if (operation === "script") {
        scriptPending = Math.max(scriptPending, result.cursor);
        script.settled(true);
      }
      if (["send", "post", "steer"].includes(String(operation)))
        chat.acknowledge(pendingView, pending.text);
      pending = undefined;
      const latest = turns.get(latestTask);
      if (operation === "post") announce("Note saved · no agent was asked to reply.");
      else if (
        latest &&
        ["uncertain", "interrupted", "completed", "paused", "held", "cancelled"].includes(
          latest.phase,
        )
      )
        announce(phases[latest.phase] ?? "Saved");
      else if (operation === "stop") announce("Stopping · awaiting provider termination");
      else announce("Saved · following committed updates");
    } else {
      if (operation === "evolve") evolution.settled(false);
      if (operation === "script") script.settled(false);
      pending = undefined;
      announce(
        result.kind === "error" && result.code === "conflict"
          ? "Room changed · review your direction and send again"
          : operation === "memory"
            ? "Memory change unavailable · review source links, scope and reference approval"
            : "Action unavailable · your direction is retained",
      );
    }
  } catch (error) {
    if (operation === "script") script.settled(false);
    offline(
      error instanceof Error && error.message === "denied"
        ? "Session unavailable · reopen the local service"
        : "Offline · save outcome unknown; reconnect retries the same action",
    );
  } finally {
    saving = false;
    controls();
  }
}
function scheduleReconnect() {
  if (retry) clearTimeout(retry);
  retry = setTimeout(() => {
    void connect(false);
  }, 1500);
}
function revokeProjection() {
  chat.reset();
  resetProjection();
  script.reset(true);
  evolution.reset(true);
  pending = undefined;
  csrf = "";
  view.input.value = "";
  view.workspace.hidden = true;
  view.access.hidden = false;
  view.accessNotice.textContent = "Session unavailable. Reopen the local service for access.";
}
function resetProjection() {
  cursor = 0;
  queuePaused = false;
  turns.clear();
  messages.clear();
  activeTask = "";
  latestTask = "";
  evidence.reset();
  studioDirection.reset();
  memory.reset();
  evolution.reset();
  evaluation.close();
  script.reset();
  view.feed.replaceChildren();
  view.output.textContent = "Reloading committed text…";
  view.outputState.textContent = "Reloading";
}
async function connect(fresh: boolean) {
  if (retry) clearTimeout(retry);
  subscription?.abort();
  const controller = new AbortController();
  subscription = controller;
  try {
    const result = await command({ op: "open" });
    if (controller.signal.aborted) return;
    if (result.kind !== "room") throw new Error("Room unavailable");
    scope = result.scope;
    const capabilities = await command({ op: "capabilities" });
    if (controller.signal.aborted) return;
    if (capabilities.kind === "capabilities") {
      readOnly = !!capabilities.readOnly;
      writerAvailable = capabilities.writer;
      trial = capabilities.trial ?? "";
      if (trial) {
        const status = element("trialStatus");
        status.hidden = false;
        status.textContent = `${trial} · Approve each send in the terminal`;
      }
      const option = view.mode.querySelector<HTMLOptionElement>('option[value="send"]');
      if (option) option.disabled = !capabilities.writer;
      if (!capabilities.writer) {
        view.mode.value = "post";
        view.input.placeholder = "Save a note for your writing room";
        view.send.textContent = "Save note";
      }
    }
    head = result.cursor;
    replayHead = result.cursor;
    view.access.hidden = true;
    view.workspace.hidden = false;
    if (fresh || !layout) {
      resetProjection();
      layout ??= bindLayout(
        view.workspace,
        element,
        capabilities.kind === "capabilities" ? capabilities.settings : undefined,
        saveSettings,
      );
      layout();
    }
    syncing = true;
    await follow({
      scope,
      cursor,
      signal: controller.signal,
      csrf,
      onEvent(event) {
        if (!controller.signal.aborted) apply(event);
      },
      onInvalid: resetProjection,
      onReady() {
        connected = true;
        syncing = false;
        controls();
        if (!latestTask) {
          view.outputState.textContent = "No turn yet";
          view.output.textContent = writerAvailable
            ? "Choose Ask team to start an agent turn."
            : "Saved notes do not start agent turns.";
        }
        announce(
          readOnly
            ? "Recovery image · read only"
            : writerAvailable
              ? "Connected · Ask team starts an agent turn"
              : "Connected · notes only. Start the room with a model for agent replies.",
        );
        if (pending) void submit();
      },
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    const denied = error instanceof Error && error.message === "denied";
    if (denied) revokeProjection();
    offline(denied ? "Session unavailable · reopen the local service" : undefined);
    if (!denied) scheduleReconnect();
  }
}
view.connect.onsubmit = async (event) => {
  event.preventDefault();
  const secret = view.code.value;
  view.code.value = "";
  try {
    const response = await json("/bootstrap", { bootstrap: secret });
    const result = (await response.json()) as { csrf?: string };
    if (!response.ok || !result.csrf) {
      view.accessNotice.textContent = "Access code unavailable. Check the local service.";
      return;
    }
    csrf = result.csrf;
    void connect(true);
  } catch {
    view.accessNotice.textContent = "Local service unavailable. Your code was not saved.";
  }
};
view.composer.onsubmit = (event) => {
  event.preventDefault();
  if (!view.input.value.trim() || pending) return;
  void submit({
    op: view.mode.value,
    text: view.input.value.trim(),
    ...(view.mode.value === "send" ? chat.fields() : {}),
  });
};
view.input.onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    view.composer.requestSubmit();
  }
};
view.stop.onclick = () => {
  if (activeTask) void submit({ op: "stop", task: activeTask });
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !view.stop.disabled && !document.querySelector(":popover-open")) {
    event.preventDefault();
    view.stop.click();
  }
});
view.reconnect.onclick = () => {
  void connect(false);
};
view.latest.onclick = bottom;
view.feed.onscroll = () => {
  if (following()) view.latest.hidden = true;
};
window.addEventListener("offline", () => {
  subscription?.abort();
  offline();
});
window.addEventListener("online", () => {
  void connect(false);
});

let layout: (() => void) | undefined;
let saves = Promise.resolve();
function saveSettings(settings: string) {
  if (readOnly) return;
  saves = saves
    .then(async () => {
      const result = await command({ op: "layout", settings });
      if (result.kind !== "layout") throw Error();
    })
    .catch(() => {
      view.notice.textContent = "Layout was not saved. Reconnect and adjust the layout again.";
    });
}
void (async () => {
  try {
    const response = await json("/session");
    const result = (await response.json()) as { csrf?: string };
    if (response.ok && result.csrf) {
      csrf = result.csrf;
      void connect(true);
    }
  } catch {
    view.accessNotice.textContent = "Local service unavailable.";
  }
})();
