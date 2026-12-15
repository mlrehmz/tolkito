import type { FeedEvent, Result, Scope } from "../studio/contracts.js";
import { conversations } from "./conversations.js";
import { directionControls } from "./direction.js";
import { evaluationControls } from "./evaluation.js";
import { evolutionControls } from "./evolution.js";
import { inspector } from "./inspector.js";
import { bindLayout } from "./layout.js";
import { memoryControls } from "./memory.js";
import { agentMentions, markMentions } from "./mentions.js";
import { copyAction, messageEditor } from "./message-actions.js";
import { bindModels } from "./models.js";
import { formatReply, wordStream } from "./reply.js";
import { scriptControls } from "./script.js";
import { files, sessionUi } from "./session-ui.js";
import { follow } from "./stream.js";
import { timelineControls } from "./timelines.js";
import { bindTransfers } from "./transfers.js";
import { workspaceControls } from "./workspace.js";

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
const mentions = agentMentions(view.input, { replyTo: () => chat.fields().replyTo });
const navigation = workspaceControls(
  () => mentions.reset(),
  () => chat.carryToShared(),
  chat.replyRole,
  chat.recipient,
);
const transfers = bindTransfers(json);
const syncModels = bindModels(json, () => {
  view.mode.value = "send";
  void connect(false);
});
window.addEventListener("beforeunload", (event) => {
  if (
    editor.dirty() ||
    chat.dirty() ||
    script.dirty() ||
    studioDirection.dirty() ||
    timelines.dirty() ||
    pending
  )
    event.preventDefault();
});
const evidence = inspector();
const studioDirection = directionControls(element("studioDirection"), (action) =>
  submit({ op: "direct", action }),
);
const memory = memoryControls(element("memory"), (action) => submit({ op: "memory", action }));
const script = scriptControls(
  element("script"),
  (action) => submit({ op: "script", action }),
  (text, replyTo) => submit({ op: "send", text, replyTo }),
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
let selectedTimeline: string | undefined;
const timelines = timelineControls({
  find: element,
  read: async (query) => {
    if (!scope || !connected) return;
    const result = await command({ ...query, scope });
    if (result.kind === "timelines" || result.kind === "comparisonView" || result.kind === "error")
      return result;
  },
  send: (action) => {
    if (action.op === "merge" && script.dirty()) {
      announce("Save or discard local script changes before merging.");
      return Promise.resolve();
    }
    return submit(action);
  },
  switchTo: (id) => {
    if (saving || pending) return;
    if (
      (editor.dirty() ||
        chat.dirty() ||
        script.dirty() ||
        studioDirection.dirty() ||
        timelines.dirty()) &&
      !window.confirm("Switch timelines and discard unsaved local changes?")
    )
      return;
    editor.close();
    chat.reset();
    view.input.value = "";
    selectedTimeline = id;
    connected = false;
    timelines.reset();
    void connect(true);
  },
});
let revising = false;
const editor = messageEditor((data) => {
  if (!scope || !connected || readOnly || saving || pending)
    return editor.failed("The room is busy or offline. Try again when connected.");
  if (data.op === "send" && !writerAvailable)
    return editor.failed("Select a model in the composer before sending.");
  revising = true;
  editor.busy();
  void submit(data);
});
let pendingView = "";
type Turn = {
  lastBatch?: string;
  handoffBrief?: string;
  row: HTMLElement;
  text: HTMLElement;
  state: HTMLElement;
  controls: HTMLElement;
  phase: string;
  attempt?: string;
  value: string;
  stream?: ReturnType<typeof wordStream>;
  independent?: boolean;
};
const rawReplies = new WeakMap<HTMLElement, string>();
const refreshSessions = sessionUi(json);
const documents = files();
element("openScript").onclick = () => {
  if (element("draft").hidden) element("toggleDraft").click();
  if (!element("tabs").hidden) element("draftTab").click();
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
let teamToolsAvailable = false;
const phases: Record<string, string> = {
  queued: "Queued",
  running: "Generating · committed text",
  completed: "Saved",
  stopping: "Stopping · awaiting provider termination",
  interrupted: "Interrupted",
  uncertain: "Reply incomplete · provider stop unconfirmed",
  held: "On hold · choose Resume to continue",
  cancelled: "Cancelled",
  stale: "Outdated · direction changed",
  blocked: "Blocked · review context",
  paused: "Paused",
  resumed: "Queued",
};
function announce(message: string) {
  view.notice.dataset.kind = /^(Connected|Saved|Note saved|Choose a provider)/.test(message)
    ? "quiet"
    : "attention";
  if (view.notice.textContent !== message) view.notice.textContent = message;
}
let readOnly = false;
let queuePaused = false;
view.queue.onclick = () => void submit({ op: queuePaused ? "resumeRoom" : "pauseRoom" });
function controls() {
  timelines.available(
    connected && !saving && !pending,
    connected && !readOnly && !saving && !pending,
  );
  studioDirection.available(!readOnly && connected && !saving && !pending, teamToolsAvailable);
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
  navigation.recipient();
  const speaking = turns.get(activeTask)?.row.dataset.roles;
  if (speaking && !chat.replyRole())
    element("recipientLabel").textContent = speaking + " is writing…";
  updateSendAction();
  navigation.enableNavigation();
  view.composer.hidden = readOnly;
  view.stop.hidden = readOnly;
  view.send.disabled = readOnly || !connected || saving || !!pending;
  view.stop.disabled = !connected || !activeTask || saving || !!pending;
  view.reconnect.hidden = connected;
  view.writerState.textContent = connected
    ? writerAvailable
      ? activeTask
        ? trial
          ? "Working · hosted turn"
          : "Working"
        : "Ready"
      : "Choose a model to begin"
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
  if (item) mirrorReply(item);
  else view.output.textContent = "No turns in this conversation.";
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
  const line = document.createElement("div");
  line.className = "speech";
  line.dir = "auto";
  line.textContent = text;
  markMentions(line);
  content.append(author, line);
  article.append(badge, content);
  view.feed.append(article);
  return { article, content, line };
}
function mirrorReply(item: Turn) {
  if (!item.text.hasChildNodes()) view.output.textContent = "Waiting for committed text…";
  else
    view.output.replaceChildren(
      ...Array.from(item.text.childNodes, (node) => node.cloneNode(true)),
    );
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
    const note = document.createElement("small");
    note.textContent = "Check that the previous request stopped before continuing.";
    item.controls.append(note);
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
  if (
    event.cursor > replayHead &&
    (event.type === "withdrawal" || event.trigger === "source withdrawn")
  ) {
    // Generated views and their inspectors may contain withdrawn source material.
    // Preserve creator messages and local drafts while removing cached derivatives.
    for (const item of turns.values()) {
      item.stream?.cancel();
      item.row.remove();
    }
    turns.clear();
    chat.remember();
    documents.reset();
    evidence.reset();
    latestTask = "";
    activeTask = "";
    view.output.textContent = "Generated output cleared after a source change.";
    view.outputState.textContent = "Source changed";
  }
  navigation.observe(event);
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
              ? `${event.peerFrom ?? "Studio"} → ${event.recipients.join(", ")}`
              : "Studio"
            : event.recipients
              ? `You → ${event.recipients.join(", ")}`
              : "You",
          event.type === "similarity"
            ? "Similar wording · review this contribution. Work continues within the existing limits."
            : studio && event.type === "queued"
              ? event.trigger === "peer consultation"
                ? `Consultation requested · ${event.text?.match(/^Question from [^:\n]+: (.+)$/m)?.[1] ?? "Scheduled"}`
                : event.trigger === "peer reply"
                  ? "Consultation reply delivered · shared with later stages that depend on this work"
                  : `Scheduled · ${event.trigger ?? "contribution"}`
              : (event.text ?? ""),
          event.event,
        );
        item.article.dataset.roles =
          [...(event.recipients ?? []), ...(event.peerFrom ? [event.peerFrom] : [])].join(",") ||
          event.role ||
          "";
        if (event.revisionOf) {
          item.article.dataset.revisionOf = event.revisionOf;
          const original = messages.get(event.revisionOf);
          if (original) {
            const jump = document.createElement("button");
            jump.type = "button";
            jump.textContent = "View original";
            jump.onclick = () => original.scrollIntoView({ block: "center" });
            item.content.append(jump);
          }
        }
        chat.filter(item.article);
        item.article.classList.add(studio ? "studio-message" : "creator");
        if (!studio && event.text && event.sender === "creator") {
          item.content.append(copyAction(() => event.text ?? ""));
          if (!readOnly && (event.type === "queued" || event.type === "message"))
            item.content.append(editor.button(event, () => turns.get(event.event)?.independent));
        }
        messages.set(event.event, item.article);
      }
    }
    if (event.type === "deleted") {
      const target = event.task ?? event.event;
      messages.get(target)?.remove();
      messages.delete(target);
      turns.get(target)?.stream?.cancel();
      turns.get(target)?.row.remove();
      turns.delete(target);
      if (latestTask === target) {
        latestTask = "";
        view.output.textContent = "Turn removed.";
        view.outputState.textContent = "Deleted";
      }
    } else if (event.task && event.type !== "message") {
      const item = turn(event.task, event.role);
      if (event.trigger === "workspace status") item.row.classList.add("workspace-status");
      if (event.type === "running" && event.attempt) {
        if (item.attempt && item.attempt !== event.attempt && item.value) {
          item.stream?.flush();
          delete item.stream;
          const label = document.createElement("small");
          label.textContent = "Previous attempt · retained partial text";
          item.text.before(label);
          const next = document.createElement("div");
          next.className = "speech";
          next.dir = "auto";
          item.state.before(next);
          item.text = next;

          item.value = "";
        }
        if (event.generation) item.independent = event.generation.independent ?? false;
        if (event.generation?.handoffBrief) item.handoffBrief = event.generation.handoffBrief;
        item.attempt = event.attempt;
      }
      if (event.type === "batch") {
        item.lastBatch = event.event;
        const previous = item.value;
        if (!previous && event.text) {
          const line = item.text;
          line.after(copyAction(() => rawReplies.get(line) ?? ""));
        }
        item.value += event.text ?? "";
        rawReplies.set(item.text, item.value);
        if (!previous && event.trigger !== "workspace status") {
          const line = item.text;
          documents.show(
            line,
            item.row.dataset.roles ?? "agent",
            () => rawReplies.get(line) ?? "",
            true,
          );
        }
        if (event.cursor <= replayHead) {
          item.stream?.cancel();
          delete item.stream;
          formatReply(item.text, item.value);
        } else {
          item.stream ??= wordStream(
            (text) =>
              update(() => {
                formatReply(item.text, text);
                if (event.trigger !== "workspace status")
                  documents.show(
                    item.text,
                    item.row.dataset.roles ?? "agent",
                    () => rawReplies.get(item.text) ?? "",
                    text !== item.value || item.phase === "running",
                  );
                if (item.phase === "completed" && text === item.value)
                  item.state.textContent =
                    event.trigger === "workspace status" ? "Workspace status" : "Saved";
                if (latestTask === event.task) {
                  mirrorReply(item);
                  view.outputState.textContent = item.state.textContent;
                }
                chat.filter(item.row);
              }),
            previous,
          );
          item.stream.append(event.text ?? "");
        }
      } else if (phases[event.type]) {
        if (event.type === "completed") item.stream?.finish();
        else item.stream?.flush();
        item.phase = event.type;
        if (item.value && event.trigger !== "workspace status") {
          const line = item.text;
          documents.show(
            line,
            item.row.dataset.roles ?? "agent",
            () => rawReplies.get(line) ?? "",
            !!item.stream?.pending,
          );
        }
        const retained =
          item.value && ["interrupted", "cancelled", "uncertain"].includes(event.type);
        item.state.textContent =
          event.trigger === "workspace status"
            ? "Workspace status"
            : (event.type === "blocked" && event.trigger
                ? `Blocked · ${event.trigger}`
                : (phases[event.type] ?? event.type)) +
              (retained ? " · partial text retained" : "");
        if (
          event.type === "completed" &&
          event.trigger !== "workspace status" &&
          item.stream?.pending
        )
          item.state.textContent = "Saved · displaying reply";
        taskControls(event.task, item);
        if (event.trigger === "output limit") {
          item.state.textContent = "Output limit reached · partial reply saved";
          if (item.lastBatch && event.role && !event.task.startsWith("studio-") && !readOnly) {
            const batch = item.lastBatch;
            const role = event.role;
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = "Continue reply";
            button.onclick = () => {
              view.mode.value = "send";
              chat.reply(batch, role);
              if (!view.input.value.trim()) view.input.value = "Continue";
              view.input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            item.controls.prepend(button);
          }
        }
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
        if (event.type !== "batch" || event.cursor <= replayHead) mirrorReply(item);
        view.outputState.textContent = item.state.textContent;
      }
    }
  });
  const article = event.task ? turns.get(event.task)?.row : undefined;
  evidence.observe(event, article);
  if (article) {
    if (event.task && !event.task.startsWith("studio-") && event.role) {
      if (event.type === "queued") chat.remember();
      const target =
        event.type === "completed"
          ? event.event
          : event.trigger === "output limit"
            ? turns.get(event.task)?.lastBatch
            : undefined;
      if (target)
        chat.remember(
          event.trigger === "workspace status"
            ? { role: event.role }
            : { id: target, role: event.role },
        );
    }
    if (event.type === "completed" && writerAvailable && event.role) {
      const author = event.role;
      const reply = document.createElement("button");
      reply.type = "button";
      reply.textContent = "Reply";
      reply.onclick = () => {
        view.mode.value = "send";
        chat.reply(event.event, author);
        updateSendAction();
      };
      const line = turns.get(event.task ?? "")?.text;
      (line?.nextElementSibling?.matches(".message-action")
        ? line.nextElementSibling
        : line
      )?.after(reply);
      if (
        author === "Interviewer" ||
        author === "Director" ||
        event.trigger === "workspace status"
      ) {
        const plan = document.createElement("button");
        plan.type = "button";
        plan.textContent = author === "Interviewer" ? "Plan team discussion" : "Open team plan";
        plan.title = "Open Brief & plan to review or start team work";
        plan.onclick = (click) => {
          navigation.openBrief(click);
          const id = event.task ? turns.get(event.task)?.handoffBrief : undefined;
          const previous = id ? messages.get(id)?.querySelector(".speech")?.textContent : null;
          const intent = element<HTMLInputElement>("briefIntent");
          if (
            previous &&
            !intent.value.trim() &&
            new TextEncoder().encode(previous).length <= 1024
          ) {
            intent.value = previous.replace(/^@Interviewer\s*/i, "");
            intent.dispatchEvent(new Event("input", { bubbles: true }));
          }
        };
        reply.after(plan);
      }
    }
    chat.filter(article);
  }
  cursor = event.cursor;
  timelines.observe(cursor);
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
      if (operation !== "fork") head = Math.max(head, result.cursor);
      timelines.settled(operation, result);
      if (operation === "evolve") evolution.settled(true);
      if (operation === "memory") memoryPending = Math.max(memoryPending, result.cursor);
      if (operation === "script") {
        scriptPending = Math.max(scriptPending, result.cursor);
        script.settled(true);
      }
      if (revising) {
        editor.close();
        revising = false;
      } else if (["send", "post", "steer"].includes(String(operation)))
        chat.acknowledge(pendingView, pending.text);
      mentions.reset();
      navigation.recipient();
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
      if (result.kind === "error") timelines.settled(operation, result);
      if (revising) {
        editor.failed("Revision could not be saved. Review the message and retry.");
        revising = false;
      }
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
  editor.close();
  revising = false;
  timelines.reset();
  selectedTimeline = undefined;
  transfers.stop();
  navigation.revoke();
  chat.reset();
  mentions.reset();
  resetProjection();
  script.reset(true);
  evolution.reset(true);
  pending = undefined;
  csrf = "";
  view.input.value = "";
  element<HTMLDivElement>("models").hidePopover();
  element("chooseModel").hidden = element("panels").hidden = true;
  view.workspace.hidden = true;
  view.access.hidden = false;
  view.accessNotice.textContent = "Session unavailable. Reopen the local service for access.";
}
function resetProjection() {
  cursor = 0;
  queuePaused = false;
  for (const item of turns.values()) item.stream?.cancel();
  documents.reset();
  turns.clear();
  chat.remember();
  messages.clear();
  activeTask = "";
  latestTask = "";
  navigation.reset();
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
    const result = await command({
      op: "open",
      ...(selectedTimeline ? { timeline: selectedTimeline } : {}),
    });
    if (controller.signal.aborted) return;
    if (result.kind !== "room") throw new Error("Room unavailable");
    scope = result.scope;
    timelines.activate(scope.timeline);
    const capabilities = await command({ op: "capabilities" });
    if (controller.signal.aborted) return;
    if (capabilities.kind === "capabilities") {
      readOnly = !!capabilities.readOnly;
      writerAvailable = capabilities.writer;
      teamToolsAvailable = capabilities.peerTools === true;
      trial = capabilities.trial ?? "";
      element("trialStatus").hidden = !trial;
      if (trial) {
        const status = element("trialStatus");
        status.hidden = false;
        status.textContent = `${trial} · Automatic requests · allowance enforced`;
      }
      const option = view.mode.querySelector<HTMLOptionElement>('option[value="send"]');
      if (option) option.disabled = false;
      if (capabilities.writer) {
        view.input.placeholder = "Write a message or type @ to invite an agent";
        view.send.textContent = view.mode.value === "send" ? "Send ↑" : "Save note";
      } else {
        view.input.placeholder = "Write your idea, then choose a model to send it…";
        view.send.textContent = "Send ↑";
      }
    }
    head = result.cursor;
    timelines.observe(result.cursor);
    replayHead = result.cursor;
    view.access.hidden = true;
    view.workspace.hidden = false;
    element("panels").hidden = false;
    refreshSessions();
    syncModels();
    transfers.start();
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
              : "Choose a provider and model to start the conversation.",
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
function updateSendAction() {
  view.send.textContent = "↑";
  const label = view.mode.value === "post" ? "Save note" : "Send ↑";
  view.send.setAttribute("aria-label", label);
  view.send.title = view.mode.value === "post" ? "Save a local note" : "Send message";
}
view.mode.onchange = updateSendAction;
view.composer.onsubmit = (event) => {
  event.preventDefault();
  if (!view.input.value.trim() || pending) return;
  if (view.mode.value === "send") {
    const problem = mentions.validation();
    if (problem) {
      announce(problem);
      view.input.focus();
      return;
    }
    if (!writerAvailable) {
      element("chooseModel").click();
      return;
    }
  }
  void submit({
    op: view.mode.value,
    text: view.input.value.trim(),
    ...(view.mode.value === "send"
      ? {
          ...chat.fields(),
          ...(mentions.recipients().length ? { recipients: mentions.recipients() } : {}),
        }
      : {}),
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
  if (
    event.key === "Escape" &&
    !view.stop.disabled &&
    !document.querySelector(":popover-open, dialog[open]")
  ) {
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
