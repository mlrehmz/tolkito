import type { Revision, Section } from "../scripts/types.js";
import type { Scope } from "../studio/contracts.js";

type Entry = {
  name: string;
  scope: Scope;
  cursor: number;
  parent?: string;
  cutoff?: number;
  born?: number;
};
type Comparison = {
  kind: "comparisonView";
  source: Revision;
  target: Revision;
  sourceHead: number;
  targetHead: number;
  review: string;
};
type Query = { op: "timelines" } | { op: "compare"; source: string };
type Action =
  | { op: "fork"; name: string; cutoff: number }
  | { op: "merge"; review: string; sections: Section[]; reason: string; confirm: true }
  | { op: "revokeTimeline"; source: string; confirm: true };
type ErrorResult = { kind: "error"; code: string };
type Receipt = { kind: "receipt"; event: string; cursor: number };
type Bindings = {
  find: <T extends HTMLElement>(id: string) => T;
  read: (
    query: Query,
  ) => Promise<{ kind: "timelines"; items: Entry[] } | Comparison | ErrorResult | undefined>;
  send: (action: Action) => Promise<void>;
  switchTo: (timeline?: string) => void;
};

/** Branch navigation and creator approval. The service owns scope and review validation. */
export function timelineControls({ find, read, send, switchTo }: Bindings) {
  const trigger = find<HTMLButtonElement>("timelineTrigger"),
    activeName = find("timelineName"),
    menu = find<HTMLElement>("timelineMenu"),
    list = find("timelineItems"),
    notice = find("timelineNotice"),
    start = find<HTMLButtonElement>("startFork"),
    form = find<HTMLFormElement>("forkTimeline"),
    name = find<HTMLInputElement>("forkName"),
    cutoff = find<HTMLInputElement>("forkCursor"),
    cutoffHelp = find("forkCursorHelp");
  const review = document.createElement("section");
  review.className = "timeline-review";
  menu.append(review);
  let timeline = "",
    cursor = 0,
    epoch = 0,
    compareEpoch = 0,
    readable = false,
    writable = false;
  let comparison: Comparison | undefined;

  function clearReview() {
    comparison = undefined;
    compareEpoch += 1;
    review.replaceChildren();
  }

  async function compare(item: Entry) {
    clearReview();
    const request = ++compareEpoch;
    notice.textContent = "Loading comparison…";
    const result = await read({ op: "compare", source: item.scope.timeline }).catch(
      () => undefined,
    );
    if (request !== compareEpoch) return;
    if (result?.kind !== "comparisonView") {
      notice.textContent = "Comparison unavailable. Both timelines need a script and access.";
      return;
    }
    if (cursor > result.targetHead) {
      notice.textContent = "Timeline changed. Open a fresh comparison before merging.";
      return;
    }
    comparison = result;
    notice.textContent = "";
    const heading = document.createElement("h3");
    heading.textContent = `Compare ${item.name} with this timeline`;
    review.append(heading);
    const form = document.createElement("form");
    const sections: Section[] = ["hook", "body", "ending"];
    for (const section of sections) {
      const field = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = section.charAt(0).toUpperCase() + section.slice(1);
      const current = document.createElement("p");
      current.textContent = `Current · ${result.target.author} · revision ${result.target.id}: ${result.target.lines[section]}`;
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = section;
      label.append(
        check,
        document.createTextNode(
          ` Take from ${item.name} · ${result.source.author} · revision ${result.source.id}: ${result.source.lines[section]}`,
        ),
      );
      field.append(legend, current, label);
      form.append(field);
    }
    const reasonLabel = document.createElement("label");
    reasonLabel.textContent = "Reason for merge ";
    const reason = document.createElement("input");
    reason.required = true;
    reason.maxLength = 500;
    reasonLabel.append(reason);
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Approve selected sections";
    save.disabled = !writable;
    const cancel = action("Close comparison", clearReview);
    form.append(reasonLabel, save, cancel);
    form.onsubmit = (event) => {
      event.preventDefault();
      const selected = [
        ...form.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked"),
      ].map((input) => input.value as Section);
      if (!comparison || !writable || !selected.length || !reason.value.trim()) {
        notice.textContent = "Select at least one section and give a reason.";
        return;
      }
      void send({
        op: "merge",
        review: comparison.review,
        sections: selected,
        reason: reason.value.trim(),
        confirm: true,
      });
    };
    review.append(form);
    heading.tabIndex = -1;
    heading.focus();
  }

  function availability() {
    start.disabled = !writable;
    for (const control of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input, button[type="submit"]',
    ))
      control.disabled = !writable;
    for (const button of list.querySelectorAll<HTMLButtonElement>("button")) {
      button.disabled = !readable || (button.dataset.write === "true" && !writable);
    }
    const submit = review.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submit) submit.disabled = !writable;
  }

  function action(label: string, run: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.dir = "auto";
    button.textContent = label;
    button.onclick = run;
    return button;
  }

  function render(items: Entry[]) {
    const active = items.find((item) => item.scope.timeline === timeline);
    if (active) {
      const earliest = active.born ?? 0;
      cutoff.min = String(earliest);
      cutoffHelp.textContent =
        earliest > 0
          ? `Include history through this event. Earliest supported event: ${earliest}.`
          : "Include history through this event. Earliest supported event: 0.";
      activeName.textContent = active.name;
      trigger.setAttribute("aria-label", `Timeline: ${active.name}`);
      trigger.title = active.name;
    }
    list.replaceChildren();
    for (const item of items) {
      const id = item.scope.timeline;
      const row = document.createElement("li");
      row.className = "timeline-row";
      if (id === timeline) {
        const current = document.createElement("span");
        current.dir = "auto";
        current.textContent = item.name;
        current.setAttribute("aria-current", "true");
        row.append(current);
      } else {
        row.append(action(item.name, () => switchTo(item.parent ? id : undefined)));
      }
      if (id !== timeline) {
        row.append(action(`Compare ${item.name}`, () => void compare(item)));
        if (item.parent) {
          const remove = action(`Remove ${item.name}`, () => {
            if (writable && window.confirm(`Remove ${item.name} and revoke access to its content?`))
              void send({ op: "revokeTimeline", source: id, confirm: true });
          });
          remove.dataset.write = "true";
          row.append(remove);
        }
      }
      if (item.cutoff !== undefined) {
        const ancestry = document.createElement("small");
        ancestry.textContent = `Forked after event ${item.cutoff}`;
        row.append(ancestry);
      }
      list.append(row);
    }
    availability();
  }

  async function refresh() {
    if (!timeline || !readable) return;
    const request = ++epoch;
    const result = await read({ op: "timelines" }).catch(() => undefined);
    if (request !== epoch) return;
    if (result?.kind === "timelines") render(result.items);
    else notice.textContent = "Could not load timelines. Reopen the menu to retry.";
  }

  function closeFork() {
    form.hidden = true;
    form.reset();
    start.hidden = false;
  }

  menu.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState === "open") void refresh();
  });
  start.onclick = () => {
    notice.textContent = "";
    start.hidden = true;
    form.hidden = false;
    cutoff.value = String(cursor);
    cutoff.max = String(cursor);
    name.focus();
  };
  find("cancelFork").onclick = () => {
    closeFork();
    start.focus();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (writable && name.value.trim() && form.reportValidity()) {
      notice.textContent = "Saving timeline…";
      void send({ op: "fork", name: name.value.trim(), cutoff: cutoff.valueAsNumber });
    }
  };

  return {
    activate(id: string) {
      if (id === timeline) return;
      clearReview();
      timeline = id;
      trigger.hidden = false;
      void refresh();
    },
    observe(next: number) {
      if (comparison && next > cursor) {
        clearReview();
        notice.textContent = "Timeline changed. Open a fresh comparison before merging.";
      }
      cursor = next;
      cutoff.max = String(next);
    },
    available(canRead: boolean, canWrite: boolean) {
      const becameReadable = canRead && !readable;
      readable = canRead;
      writable = canWrite;
      availability();
      if (becameReadable) void refresh();
    },
    reset() {
      epoch += 1;
      timeline = "";
      cursor = 0;
      cutoff.min = "0";
      cutoffHelp.textContent = "Include history through this event. Earliest supported event: 0.";
      readable = false;
      writable = false;
      list.replaceChildren();
      clearReview();
      activeName.textContent = "Timeline";
      trigger.removeAttribute("aria-label");
      trigger.removeAttribute("title");
      trigger.hidden = true;
      notice.textContent = "";
      if (menu.matches(":popover-open")) menu.hidePopover();
      closeFork();
    },
    settled(operation: unknown, result: Receipt | ErrorResult) {
      if (operation === "merge" || operation === "revokeTimeline") {
        clearReview();
        notice.textContent =
          result.kind === "receipt"
            ? "Change saved."
            : "Change unavailable or comparison expired. Review again.";
        void refresh();
        return;
      }
      if (operation !== "fork") return;
      if (result.kind === "receipt") {
        closeFork();
        notice.textContent = "Timeline created.";
        void refresh();
      } else {
        notice.textContent =
          result.code === "conflict"
            ? "The room changed. Check the committed cursor and try again."
            : "Could not fork here. Check the name and choose a committed cursor.";
      }
    },
    dirty: () => !form.hidden && !!name.value,
  };
}
