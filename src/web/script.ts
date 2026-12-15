import type { ScriptAction, ScriptView, Section } from "../scripts/types.js";
import type { FeedEvent } from "../studio/contracts.js";

const sections: Section[] = ["hook", "body", "ending"];

/** Committed revisions are immutable; unsent text and comparison selection stay local. */
export function scriptControls(
  root: HTMLElement,
  send: (action: ScriptAction) => Promise<void>,
  discuss: (text: string, source: string) => Promise<void>,
  exportText: (revision: number) => Promise<string | undefined>,
) {
  function node<T extends HTMLElement>(id: string): T {
    const found = document.getElementById(id);
    if (!found) throw new Error(`Missing script control: ${id}`);
    return found as T;
  }
  const fields = {
    hook: node<HTMLTextAreaElement>("scriptHook"),
    body: node<HTMLTextAreaElement>("scriptBody"),
    ending: node<HTMLTextAreaElement>("scriptEnding"),
  };
  const state = node("scriptState"),
    notice = node("scriptNotice"),
    reason = node<HTMLInputElement>("scriptReason"),
    section = node<HTMLSelectElement>("scriptSection"),
    base = node<HTMLSelectElement>("scriptBase"),
    source = node<HTMLSelectElement>("scriptSource"),
    approved = node<HTMLSelectElement>("scriptExportRevision");
  let view: ScriptView = { history: [], proposals: [], approved: [] };
  let enabled = false,
    readable = false,
    decision = "",
    editBase = 0,
    busy = false;
  let baseline = { hook: "", body: "", ending: "" };
  let localAction: ScriptAction | undefined;
  let exportEpoch = 0;
  let exportRevision: number | undefined;
  const generations = new Map<string, number>();
  const sources = new Map<string, { role: string; base: number }>();
  const head = () => view.history.at(-1);
  const title = (key: Section) => key.charAt(0).toUpperCase() + key.slice(1);
  const dirtySections = () => sections.filter((key) => fields[key].value !== baseline[key]);
  const dirty = () => dirtySections().length > 0;
  function describe() {
    const latest = head();
    root.dataset.head = String(latest?.id ?? 0);
    state.textContent = busy
      ? "Saving · awaiting committed revision"
      : dirty()
        ? `Unsaved local changes · ${dirtySections().map(title).join(", ")}${latest && editBase !== latest.id ? ` · based on revision ${editBase}; current ${latest.id}` : ""}`
        : latest
          ? editBase !== latest.id
            ? `Loaded revision ${editBase} · current saved revision ${latest.id}`
            : `Saved revision ${latest.id} · ${view.approved.includes(latest.id) ? "Creator approved" : "Working draft · not approved"}`
          : "No saved script";
  }
  function clearExport() {
    exportEpoch++;
    exportRevision = undefined;
    node<HTMLTextAreaElement>("scriptExportText").value = "";
    if (notice.textContent?.startsWith("Export")) notice.textContent = "";
  }
  function available(value: boolean, canExport = value) {
    enabled = value;
    readable = canExport;
    const ready = !!decision || !!head();
    node("scriptEmpty").hidden = ready;
    node("scriptForm").hidden = !ready;
    for (const control of root.querySelectorAll<
      HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >("button, input, textarea, select")) {
      control.disabled = !value;
    }
    node("historyTools").hidden = !head();
    node("scriptCreate").hidden = !!head();
    node<HTMLButtonElement>("scriptCreate").disabled = !value || !!head() || !decision;
    for (const id of ["scriptSave", "scriptRestore", "scriptLoad"])
      node<HTMLButtonElement>(id).disabled = !value || !head();
    node<HTMLButtonElement>("scriptApprove").disabled =
      !value || !head() || dirty() || editBase !== head()?.id;
    node<HTMLButtonElement>("scriptPropose").disabled = !value || !head() || !source.value;
    approved.disabled = !canExport;
    node<HTMLButtonElement>("scriptExport").disabled = !canExport || !approved.value;
    node<HTMLTextAreaElement>("scriptExportText").disabled = false;
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      '[data-script-action="accept"]',
    )) {
      const proposal = view.proposals.find((item) => item.id === button.dataset.proposal);
      button.disabled = !value || proposal?.base !== head()?.id;
    }
  }
  function update() {
    describe();
    available(enabled, readable);
  }
  function compare() {
    const selected = view.history.find((revision) => revision.id === Number(base.value));
    const container = node("scriptComparison");
    container.replaceChildren();
    if (!selected) return;
    for (const key of sections) {
      const title = document.createElement("b"),
        text = document.createElement("pre");
      title.textContent = `${key} · revision ${selected.id} → current draft`;
      text.dir = "auto";
      text.textContent = `Base:\n${selected.lines[key]}\n\nDraft:\n${fields[key].value}`;
      container.append(title, text);
    }
  }
  function load() {
    const selected = view.history.find((revision) => revision.id === Number(base.value));
    if (!selected) return;
    if (
      dirty() &&
      !window.confirm(
        `Replace unsaved changes in ${dirtySections().map(title).join(", ")} with saved revision ${selected.id}? Your local changes will be lost.`,
      )
    ) {
      notice.textContent = "Load cancelled · unsaved local changes retained.";
      return;
    }
    for (const key of sections) fields[key].value = selected.lines[key];
    baseline = { ...selected.lines };
    editBase = selected.id;
    notice.textContent = `Loaded revision ${selected.id}. Restore creates a new revision; loading does not save.`;
    update();
    compare();
  }
  async function act(action: ScriptAction) {
    if (!enabled || busy) return;
    if (action.kind !== "approve" && !action.reason.trim()) {
      notice.textContent = "Add a reason for this change.";
      reason.focus();
      return;
    }
    busy = true;
    localAction = action;
    notice.textContent = "Saving · local text retained until committed.";
    describe();
    await send(action);
  }
  for (const field of Object.values(fields))
    field.oninput = () => {
      update();
      compare();
    };
  base.onchange = compare;
  source.onchange = () => {
    const selected = sources.get(source.value);
    if (selected) base.value = String(selected.base);
    compare();
    update();
  };
  node("scriptLoad").onclick = load;
  node("scriptCreate").onclick = () =>
    void act({
      kind: "create",
      decision,
      lines: { hook: fields.hook.value, body: fields.body.value, ending: fields.ending.value },
      reason: reason.value,
    });
  node<HTMLFormElement>("scriptForm").onsubmit = (event) => {
    event.preventDefault();
    const key = section.value as Section;
    void act({
      kind: "edit",
      base: editBase,
      section: key,
      text: fields[key].value,
      reason: reason.value,
    });
  };
  node("scriptApprove").onclick = () => {
    const latest = head();
    if (latest) void act({ kind: "approve", base: latest.id });
  };
  node("scriptRestore").onclick = () => {
    const latest = head();
    if (latest)
      void act({
        kind: "restore",
        base: latest.id,
        revision: Number(base.value),
        reason: reason.value,
      });
  };
  node("scriptPropose").onclick = () =>
    void act({
      kind: "propose",
      base: Number(base.value),
      section: section.value as Section,
      source: source.value,
      reason: reason.value,
    });
  node("scriptExport").onclick = async () => {
    const revision = Number(approved.value);
    if (!readable || !view.approved.includes(revision)) return;
    clearExport();
    exportRevision = revision;
    const epoch = exportEpoch;
    notice.textContent = `Exporting approved revision ${revision}…`;
    const text = await exportText(revision);
    if (
      epoch !== exportEpoch ||
      !readable ||
      Number(approved.value) !== revision ||
      !view.approved.includes(revision)
    )
      return;
    if (text === undefined) {
      notice.textContent = "Export unavailable · select a saved, approved revision.";
      return;
    }
    node<HTMLTextAreaElement>("scriptExportText").value = text;
    notice.textContent = `Exported approved revision ${revision} · spoken text only.`;
  };
  approved.onchange = clearExport;
  function options(select: HTMLSelectElement, entries: [string, string][]) {
    const previous = select.value;
    select.replaceChildren(
      ...entries.map(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }),
    );
    if (entries.some(([value]) => value === previous)) select.value = previous;
    else if (select === base || select === approved) select.value = entries.at(-1)?.[0] ?? "";
  }
  function render() {
    options(
      base,
      view.history.map((revision) => [
        String(revision.id),
        `Revision ${revision.id} · ${revision.author}`,
      ]),
    );
    options(
      approved,
      view.approved.map((revision) => [String(revision), `Approved revision ${revision}`]),
    );
    if (exportRevision !== undefined && exportRevision !== Number(approved.value)) clearExport();
    options(source, [
      ["", "Select Writer or Editor output"],
      ...[...sources].map(([id, item]): [string, string] => [
        id,
        `${item.role} · base ${item.base} · ${id}`,
      ]),
    ]);
    const history = node("scriptHistory");
    history.replaceChildren();
    for (const revision of view.history) {
      const item = document.createElement("li"),
        text = document.createElement("pre");
      item.dataset.revision = String(revision.id);
      text.textContent = `Revision ${revision.id} · parent ${revision.parent} · ${revision.author}${view.approved.includes(revision.id) ? " · Creator approved" : " · Working draft"}\nReason: ${revision.reason}\nSource: ${revision.source}${revision.restored ? `\nRestored revision ${revision.restored}` : ""}`;
      item.append(text);
      history.append(item);
    }
    const proposals = node("scriptProposals");
    proposals.replaceChildren();
    for (const proposal of view.proposals) {
      const item = document.createElement("section"),
        title = document.createElement("b"),
        details = document.createElement("details"),
        summary = document.createElement("summary"),
        text = document.createElement("pre");
      item.dataset.proposal = proposal.id;
      title.textContent = `${proposal.section} · ${proposal.author} · ${proposal.status}${proposal.base !== head()?.id ? " · Stale comparison" : ""}`;
      summary.textContent = `Review proposal · base revision ${proposal.base}`;
      const original = view.history.find((revision) => revision.id === proposal.base);
      text.dir = "auto";
      text.textContent = `Base revision ${proposal.base}:\n${original?.lines[proposal.section] ?? "Unavailable"}\n\nCurrent revision ${head()?.id}:\n${head()?.lines[proposal.section] ?? ""}\n\nProposed:\n${proposal.text}\n\nReason: ${proposal.reason}\nSource: ${proposal.source}${proposal.from ? `\nRefreshed from: ${proposal.from}` : ""}`;
      if (proposal.decision) text.textContent += `\nCreator decision: ${proposal.decision.reason}`;
      details.append(summary, text);
      item.append(title, details);
      if (proposal.status === "pending") {
        for (const action of ["accept", "reject", "refresh", "discuss"] as const) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent =
            action === "refresh"
              ? "Offer against current revision"
              : action === "discuss"
                ? `Discuss with ${proposal.author}`
                : action.charAt(0).toUpperCase() + action.slice(1);
          button.dataset.scriptAction = action;
          button.dataset.proposal = proposal.id;
          button.onclick = () => {
            if (!enabled) return;
            if (action === "discuss") {
              void discuss(
                `Discuss the ${proposal.section} proposal ${proposal.id} from ${proposal.author}, based on revision ${proposal.base}.`,
                proposal.source,
              );
            } else {
              const latest = head();
              if (latest)
                void act({
                  kind: action,
                  base: latest.id,
                  proposal: proposal.id,
                  reason: reason.value,
                });
            }
          };
          item.append(button);
        }
      }
      proposals.append(item);
    }
    compare();
    update();
  }
  function observe(event: FeedEvent) {
    if (event.type === "direction" && event.direction?.status !== "Decided") {
      decision = "";
      node("scriptDecision").textContent = "Finish a room decision before creating a script.";
    }
    if (
      event.type === "resolve" ||
      (event.type === "direction" &&
        event.direction?.status === "Decided" &&
        event.trigger !== "reserved")
    ) {
      decision = event.event;
      node("scriptDecision").textContent = `Direction agreed · write your first revision`;
    }
    if (event.task && event.generation) {
      const generationBase = event.generation.scriptBase;
      if (
        generationBase !== undefined &&
        Number.isSafeInteger(generationBase) &&
        generationBase > 0
      )
        generations.set(event.task, generationBase);
      else generations.delete(event.task);
    }
    if (event.type === "completed" && (event.role === "Writer" || event.role === "Editor")) {
      const generationBase =
        event.generation?.scriptBase ?? (event.task ? generations.get(event.task) : undefined);
      if (
        generationBase !== undefined &&
        Number.isSafeInteger(generationBase) &&
        generationBase > 0
      )
        sources.set(event.event, { role: event.role, base: generationBase });
    }
    if (event.script) {
      const wasDirty = dirty();
      const oldHead = head()?.id;
      const withdrawal = event.type === "withdrawal" || event.trigger === "source withdrawn";
      const affected =
        withdrawal &&
        view.history.some((previous) => {
          const current = event.script?.history.find((revision) => revision.id === previous.id);
          return !current || sections.some((key) => previous.lines[key] !== current.lines[key]);
        });
      view = event.script;
      if (affected) {
        const latest = head();
        clearExport();
        for (const key of sections) {
          fields[key].value = latest?.lines[key] ?? "";
          baseline[key] = fields[key].value;
        }
        editBase = latest?.id ?? 0;
        reason.value = "";
        localAction = undefined;
        busy = false;
        notice.textContent = wasDirty
          ? "A source was withdrawn. Local script changes were discarded to remove its content."
          : "A source was withdrawn. Affected script content was removed.";
      }
      if (exportRevision !== undefined && !view.approved.includes(exportRevision)) clearExport();
      const latest = head();
      if (!affected && latest && latest.id !== oldHead) {
        const own =
          localAction &&
          ((localAction.kind === "edit" &&
            latest.section === localAction.section &&
            latest.lines[localAction.section] === localAction.text) ||
            (localAction.kind === "create" &&
              sections.every(
                (key) =>
                  latest.lines[key] ===
                  (localAction as Extract<ScriptAction, { kind: "create" }>).lines[key],
              )));
        for (const key of sections) {
          if (
            !wasDirty ||
            (own && localAction?.kind === "create") ||
            fields[key].value === baseline[key] ||
            (own && localAction?.kind === "edit" && localAction.section === key)
          ) {
            fields[key].value = latest.lines[key];
            baseline[key] = latest.lines[key];
          }
        }
        if (!wasDirty || own) editBase = latest.id;
        if (own) {
          const savedSection = localAction?.kind === "edit" ? localAction.section : undefined;
          busy = false;
          localAction = undefined;
          const remaining = dirtySections();
          notice.textContent = `${savedSection ? `${title(savedSection)} saved` : "Saved"} · revision ${latest.id} · ${remaining.length ? `${remaining.map(title).join(", ")} still unsaved.` : "source and rationale retained."}`;
        }
      }
    }
    if (event.script || event.type === "completed") render();
    else update();
  }
  available(false);
  return {
    available,
    dirty,
    observe,
    settled(saved: boolean) {
      busy = false;
      if (!saved) {
        localAction = undefined;
        notice.textContent =
          "Script change not saved · review the current revision; local text retained.";
      } else if (localAction) notice.textContent = "Request committed · following saved revisions.";
      update();
    },
    reset(forgetDraft = false) {
      clearExport();
      notice.textContent = "";
      view = { history: [], proposals: [], approved: [] };
      decision = "";
      generations.clear();
      sources.clear();
      if (forgetDraft) {
        baseline = { hook: "", body: "", ending: "" };
        for (const field of Object.values(fields)) field.value = "";
        editBase = 0;
        localAction = undefined;
        reason.value = "";
      }
      render();
    },
  };
}
