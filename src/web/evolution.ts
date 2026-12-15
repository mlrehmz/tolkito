import type { Action, EvolutionView, Proposal } from "../evolution/types.js";
import type { FeedEvent } from "../studio/contracts.js";

/** Explicit metadata workspace. Sealed outputs never reach this view or the feed. */
export function evolutionControls(
  root: HTMLElement,
  send: (action: Action) => Promise<void>,
  read: () => Promise<EvolutionView | undefined>,
  launch: (id: string, start: boolean) => Promise<void>,
  releases: () => Promise<void>,
) {
  function node<T extends HTMLElement>(id: string): T {
    const found = root.querySelector<T>(`#evolution${id}`);
    if (!found) throw new Error(`Missing evolution control: ${id}`);
    return found;
  }
  const body = node("Body"),
    notice = node("Notice"),
    baseline = node<HTMLSelectElement>("Baseline"),
    evidence = node<HTMLSelectElement>("Evidence"),
    source = node<HTMLSelectElement>("Source"),
    author = node<HTMLSelectElement>("Author"),
    form = node<HTMLFormElement>("Proposal");
  let enabled = false,
    readable = false,
    loading = false;
  let view: EvolutionView | undefined;
  let epoch = 0;
  const completed = new Map<string, string>();
  const value = (id: string) => node<HTMLInputElement>(id).value;
  // Keep the writing room useful before the creator chooses to design an experiment.
  // Reuse the original form controls so validation and exact proposal contracts stay intact.
  const proposal = document.createElement("details");
  const proposalSummary = document.createElement("summary");
  proposalSummary.textContent = "Propose an improvement";
  form.before(proposal);
  proposal.append(proposalSummary, form);
  const stages = [
    { title: "1. Evidence and expected outcome", first: "Baseline", last: "Risk" },
    { title: "2. Exact behavior change", first: "Field", last: "Budget" },
    { title: "3. Comparison plan and limits", first: "Target", last: "Limit" },
  ];
  for (const [index, stage] of stages.entries()) {
    const first = node(stage.first).closest("label");
    const last = node(stage.last).closest("label");
    if (!first || !last) throw new Error("Missing experiment form labels");
    const group = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = stage.title;
    group.open = index === 0;
    first.before(group);
    group.append(summary);
    let current: ChildNode | null = first;
    while (current) {
      const next: ChildNode | null = current.nextSibling;
      group.append(current);
      if (current === last) break;
      current = next;
    }
  }
  // Browser validation must be able to reveal and focus any missing field.
  form.addEventListener(
    "invalid",
    (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      let parent = event.target.parentElement;
      while (parent && parent !== root) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
    },
    true,
  );
  function available(write: boolean, inspect = write) {
    enabled = write;
    readable = inspect;
    for (const control of root.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement
    >("input, button, select, textarea")) {
      if (control.id === "evolutionToggle") continue;
      control.disabled = loading || !(control.id === "evolutionRefresh" ? readable : enabled);
      if (control.dataset.blocked === "true") control.disabled = true;
    }
  }
  function manifest() {
    const pin = view?.stable.find((item) => `${item.role}:${item.version}` === baseline.value);
    node("Manifest").textContent = pin
      ? JSON.stringify(pin, null, 2)
      : "No stable manifest available.";
  }
  function option(select: HTMLSelectElement, id: string, label: string) {
    const entry = document.createElement("option");
    entry.value = id;
    entry.textContent = label;
    select.append(entry);
  }
  function retained(select: HTMLSelectElement, fill: () => void) {
    const selected = [...select.selectedOptions].map((item) => item.value);
    select.replaceChildren();
    fill();
    for (const item of select.options) if (selected.includes(item.value)) item.selected = true;
  }
  function review(next: EvolutionView) {
    view = next;
    retained(baseline, () => {
      for (const pin of next.stable)
        option(
          baseline,
          `${pin.role}:${pin.version}`,
          `${pin.role} · stable ${pin.version} · ${pin.id}`,
        );
    });
    retained(evidence, () => {
      for (const item of next.observations)
        option(evidence, item.source, `${item.role} · ${item.source} · ${item.tactic}`);
    });
    manifest();
    node("Observations").replaceChildren();
    for (const item of next.observations) {
      const line = document.createElement("p");
      line.textContent = `${item.role} · source ${item.source}\n${item.tactic}`;
      node("Observations").append(line);
    }
    const studies = node("Studies");
    studies.replaceChildren();
    for (const study of next.studies) {
      const section = document.createElement("section");
      section.dataset.study = study.id;
      const title = document.createElement("h3"),
        details = document.createElement("details"),
        summary = document.createElement("summary"),
        text = document.createElement("pre");
      title.textContent = `${study.proposal.role} · ${study.status} · ${study.id}`;
      summary.textContent = "Review exact proposal, diff and pinned dependencies";
      text.dir = "auto";
      text.textContent = [
        `Author · ${study.proposal.author}`,
        `Parent · ${study.baseline.id} revision ${study.baseline.version}`,
        `Evidence · ${study.proposal.evidence.join(", ")}`,
        `Expected improvement · ${study.proposal.hypothesis}`,
        `Counterexample · ${study.proposal.counterexample}`,
        `Risk · ${study.proposal.risk}`,
        `Context cost · ${study.cost} UTF-8 bytes / budget ${study.proposal.budget}`,
        `Warnings · ${study.warnings.join("; ") || "None; semantic consistency is not established"}`,
        `Unusable evidence reason · ${study.reason ?? "None recorded"}`,
        `Generation attempts · ${study.attempts}`,
        `Frozen configuration · ${JSON.stringify(study.configuration)}`,
        `Component · ${study.proposal.field}\nRemoved · ${study.proposal.before || "None"}\nAdded · ${study.proposal.after || "None (removal)"}`,
        `Experiment plan · ${JSON.stringify(study.proposal.plan, null, 2)}`,
        `Baseline manifest and dependencies · ${JSON.stringify(study.baseline, null, 2)}`,
        `Candidate manifest and dependencies · ${JSON.stringify(study.variant, null, 2)}`,
        "Outputs are available through the review panel.",
      ].join("\n\n");
      details.append(summary, text);
      section.append(title, details);
      const act = (label: string, action: Action, blocked: boolean) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.dataset.blocked = String(blocked);
        button.onclick = () => {
          if (enabled && !blocked) void send(action);
        };
        section.append(button);
      };
      if (study.status === "sealed") {
        const reviewButton = document.createElement("button");
        reviewButton.type = "button";
        reviewButton.textContent = "Open comparison";
        reviewButton.onclick = () => void launch(study.id, true);
        section.append(reviewButton);
      }
      if (study.status === "proposed") {
        const label = document.createElement("label"),
          identity = document.createElement("input");
        identity.type = "checkbox";
        identity.setAttribute("aria-label", "Approve protected persona change");
        label.append(identity, " I explicitly approve this protected creative commitment change");
        label.hidden = study.proposal.field !== "persona";
        section.append(label);
        const approve = document.createElement("button");
        approve.type = "button";
        approve.textContent = "Authorize exact experiment";
        approve.dataset.action = "authorize";
        approve.onclick = () => {
          if (!enabled) return;
          if (study.proposal.field === "persona" && !identity.checked) {
            notice.textContent = "Explicit protected persona approval is required.";
            identity.focus();
            return;
          }
          void send({ kind: "authorize", id: study.id, identity: identity.checked });
        };
        section.append(approve);
      }
      if (study.status === "authorized")
        act("Run authorized local comparison", { kind: "run", id: study.id }, false);
      if (study.status !== "disposed")
        act("Dispose experiment", { kind: "dispose", id: study.id }, false);
      studies.append(section);
    }
    if (!next.studies.length) studies.textContent = "No experimental proposals.";
    for (const id of next.blindIds ?? []) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Resume blind comparison";
      button.onclick = () => void launch(id, false);
      studies.append(button);
    }
    const releaseButton = document.createElement("button");
    releaseButton.type = "button";
    releaseButton.textContent = "Releases and recovery";
    releaseButton.onclick = () => void releases();
    studies.append(releaseButton);
    root.dataset.loaded = "true";
    available(enabled, readable);
  }
  async function refresh() {
    if (!readable || loading) return;
    const requested = epoch;
    loading = true;
    available(enabled, readable);
    notice.textContent = "Reading experiment metadata…";
    try {
      const next = await read();
      if (requested !== epoch) return;
      if (next) {
        review(next);
        notice.textContent = "Metadata refreshed. Active guidance is unchanged.";
      } else notice.textContent = "Experiment metadata unavailable. Your draft is retained.";
    } catch {
      notice.textContent = "Experiment metadata unavailable. Your draft is retained.";
    } finally {
      loading = false;
      available(enabled, readable);
    }
  }
  node("Toggle").onclick = () => {
    body.hidden = !body.hidden;
    node("Toggle").setAttribute("aria-expanded", String(!body.hidden));
    if (!body.hidden) void refresh();
  };
  node("Refresh").onclick = () => void refresh();
  baseline.onchange = manifest;
  node<HTMLFormElement>("Observation").onsubmit = (event) => {
    event.preventDefault();
    if (enabled && node<HTMLFormElement>("Observation").reportValidity())
      void send({ kind: "observe", source: source.value, tactic: value("Tactic").trim() });
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!enabled || !form.reportValidity()) return;
    const pin = view?.stable.find((item) => `${item.role}:${item.version}` === baseline.value);
    if (!pin) return;
    const inputs = value("Inputs")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      limit = Number(value("Limit"));
    if (inputs.length < 1 || inputs.length > 8 || limit < inputs.length * 2 || limit > 16) {
      notice.textContent = "Use 1–8 inputs and allow two calls per input, up to 16 calls.";
      return;
    }
    void send({
      kind: "propose",
      role: pin.role,
      base: pin.version,
      author: author.value,
      evidence: [...evidence.selectedOptions].map((item) => item.value),
      hypothesis: value("Hypothesis").trim(),
      counterexample: value("Counterexample").trim(),
      risk: value("Risk").trim(),
      field: value("Field") as Proposal["field"],
      before: value("Before"),
      after: value("After"),
      budget: Number(value("Budget")),
      plan: {
        target: value("Target").trim(),
        protected: value("Protected").trim(),
        constraints: value("Constraints").trim(),
        decision: value("Decision").trim(),
        model: value("Model").trim(),
        inputs,
        limit,
      },
    });
  };
  available(false);
  return {
    available,
    observe(event: FeedEvent) {
      if (
        event.type === "completed" &&
        event.trigger !== "workspace status" &&
        event.role &&
        !completed.has(event.event)
      ) {
        completed.set(event.event, event.role);
        option(source, event.event, `${event.role} · ${event.event}`);
        option(author, event.event, `${event.role} · ${event.event}`);
      }
      if (
        event.type === "evolution" &&
        root.dataset.loaded === "true" &&
        !notice.textContent?.startsWith("Saved.")
      )
        notice.textContent =
          "Experiment metadata changed. Refresh to inspect current consent and status.";
    },
    settled(saved: boolean) {
      notice.textContent = saved
        ? "Saved. Refresh to inspect the exact committed experiment."
        : "Experiment action unavailable. Your draft is retained; refresh before retrying.";
    },
    reset(discard = false) {
      epoch++;
      if (discard) {
        form.reset();
        node<HTMLFormElement>("Observation").reset();
      }
      view = undefined;
      completed.clear();
      source.replaceChildren();
      option(source, "", "Select completed output");
      author.replaceChildren();
      option(author, "creator", "Creator");
      baseline.replaceChildren();
      evidence.replaceChildren();
      node("Studies").replaceChildren();
      node("Observations").replaceChildren();
      node("Manifest").textContent = "";
      notice.textContent = "";
      delete root.dataset.loaded;
    },
  };
}
