import type { DirectionAction, DirectionView, Mode } from "../direction/types.js";
import type { Role } from "../studio/contracts.js";

/** Direction controls project committed state; authority and budgets stay server-side. */
export function directionControls(
  root: HTMLElement,
  send: (action: DirectionAction) => Promise<void>,
) {
  function node<T extends HTMLElement>(id: string): T {
    const found = root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(`Missing direction control: ${id}`);
    return found;
  }
  const fields = {
    format: node<HTMLInputElement>("briefFormat"),
    intent: node<HTMLInputElement>("briefIntent"),
    audience: node<HTMLInputElement>("briefAudience"),
    constraints: node<HTMLInputElement>("briefConstraints"),
  };
  const limit = node<HTMLInputElement>("directionLimit"),
    mode = node<HTMLSelectElement>("collaborationMode"),
    briefForm = node<HTMLFormElement>("briefForm"),
    planForm = node<HTMLFormElement>("planForm"),
    invitation = node<HTMLFormElement>("invitationForm"),
    resolution = node<HTMLFormElement>("resolutionForm"),
    pending = node("pendingDecision"),
    preview = node("decisionPreview"),
    notice = node("directionNotice");
  let state: DirectionView | undefined;
  let enabled = false;
  let teamTools = false;
  let dirty = false;
  const descriptions = {
    collaborative: "Confirm the brief, direction and major decisions.",
    supervised: "Approve each production stage before it advances.",
    autonomous: "Proceed within the accepted brief and limits. Required decisions still wait.",
  };
  for (const [buttonId, contentId] of [
    ["directionToggle", "directionBody"],
    ["planToggle", "planBody"],
    ["previewDecision", "decisionPreview"],
  ] as const) {
    const button = node<HTMLButtonElement>(buttonId),
      content = node(contentId);
    button.onclick = () => {
      content.hidden = !content.hidden;
      if (contentId === "directionBody" && content.hidden) root.style.removeProperty("height");
      button.setAttribute("aria-expanded", String(!content.hidden));
    };
  }
  function availability() {
    for (const control of root.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement
    >("input, textarea, select, button")) {
      if (["directionToggle", "planToggle", "previewDecision"].includes(control.id)) continue;
      control.disabled = !enabled;
    }
    limit.disabled = !enabled || !!state;
    mode.disabled = !enabled || !state;
    for (const control of invitation.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement
    >("input, select, button"))
      control.disabled = !enabled || !state?.canInvite;
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-offer]"))
      button.disabled = !enabled || !state?.canInvite;
    node<HTMLButtonElement>("raiseIssue").disabled =
      !enabled || state?.pending?.gate !== "objection";
    const templatePlanner = node<HTMLButtonElement>("proposePlan");
    templatePlanner.hidden =
      state?.pending?.gate !== "brief" || state.pending.label === "Review team plan";
    templatePlanner.textContent = teamTools ? "Adapt Shorts template" : "Ask Director for plan";
    node<HTMLButtonElement>("teamPlan").hidden =
      !teamTools ||
      state?.pending?.gate !== "brief" ||
      state.pending.label === "Review team plan" ||
      state.limit - state.used < 7;
    node<HTMLButtonElement>("finishDirection").disabled = !enabled || !state;
  }
  async function act(action: DirectionAction) {
    if (!enabled) return;
    notice.textContent = "";
    await send(action);
  }
  /** Planning asks for explicit permission before spending a Director turn. */
  function proposePlan(): void {
    if (state?.pending?.gate === "brief") void act({ kind: "propose" });
  }
  /** A named stage distinguishes subscriptions and grounded responses from invitations. */
  function participate(): void {
    if (!invitation.reportValidity()) return;
    const text = node<HTMLInputElement>("invitationText").value.trim();
    const trigger = node<HTMLSelectElement>("invitationTrigger").value;
    const role = node<HTMLSelectElement>("invitationRole").value as Role;
    const stage = node<HTMLSelectElement>("invitationStage").value;
    if (trigger === "subscribe") {
      if (stage) void act({ kind: "subscribe", role, stage });
    } else if (stage && ["challenge", "coaching", "volunteer"].includes(trigger)) {
      if (text)
        void act({
          kind: "respond",
          role,
          trigger: trigger as "challenge" | "coaching" | "volunteer",
          stage,
          text,
        });
    } else if (text) {
      void act({
        kind: "invite",
        role,
        trigger: trigger as "subscription" | "volunteer" | "challenge" | "coaching" | "specialist",
        text,
      });
    }
  }
  function stageChoices() {
    const trigger = node<HTMLSelectElement>("invitationTrigger").value;
    const subscribe = trigger === "subscribe";
    const target = node<HTMLSelectElement>("invitationStage");
    const selected = target.value;
    target.replaceChildren();
    if (!subscribe) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No stage · one-off invitation";
      target.append(option);
    }
    if (subscribe || ["challenge", "coaching", "volunteer"].includes(trigger))
      for (const step of state?.plan ?? []) {
        if (subscribe && ["writer", "critic"].includes(step.id)) continue;
        const option = document.createElement("option");
        option.value = step.id;
        option.textContent = `${step.id} · ${step.deliverable}`;
        target.append(option);
      }
    if ([...target.options].some((option) => option.value === selected)) target.value = selected;
    target.required = subscribe;
    node<HTMLInputElement>("invitationText").required = !subscribe;
    const button = invitation.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (button) button.textContent = subscribe ? "Subscribe to stage" : "Invite contribution";
  }
  /** Offers remain proposals until the creator requests their bounded investigation. */
  function renderOffers(): void {
    const offers = node("directionOffers");
    offers.replaceChildren();
    offers.hidden = !state?.offers?.length;
    for (const offer of state?.offers ?? []) {
      const text = document.createElement("p");
      text.textContent = `${offer.role} offers: ${offer.text}`;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.offer = offer.stage;
      button.textContent = `Investigate ${offer.stage} · ${offer.role}`;
      button.onclick = () => {
        if (state?.canInvite) void act({ kind: "respond", trigger: "volunteer", ...offer });
      };
      offers.append(text, button);
    }
  }
  node("proposePlan").onclick = proposePlan;
  node("teamPlan").onclick = () => {
    if (state?.pending?.gate === "brief") void act({ kind: "team" });
  };
  node("invitationTrigger").onchange = stageChoices;
  briefForm.oninput = () => {
    dirty = true;
    for (const field of Object.values(fields))
      field.setCustomValidity(
        new TextEncoder().encode(field.value).length > 1024 ? "Use at most 1024 UTF-8 bytes." : "",
      );
  };
  briefForm.onsubmit = (event) => {
    event.preventDefault();
    if (!briefForm.reportValidity()) return;
    const brief = {
      format: fields.format.value.trim(),
      intent: fields.intent.value.trim(),
      audience: fields.audience.value.trim(),
      constraints: fields.constraints.value.trim(),
    };
    if (Object.values(brief).some((value) => !value)) return;
    dirty = false;
    void act({ kind: "brief", brief, limit: state?.limit ?? Number(limit.value) });
  };
  node("skipBrief").onclick = () => {
    if (!state && !limit.reportValidity()) return;
    dirty = false;
    void act({
      kind: "brief",
      brief: {
        format: "Shorts",
        intent: "Create an engaging original short",
        audience: "General audience",
        constraints: "A concise, original short",
      },
      limit: state?.limit ?? Number(limit.value),
    });
  };
  mode.onchange = () => {
    node("modeHelp").textContent = descriptions[mode.value as Mode];
    void act({ kind: "mode", mode: mode.value as Mode });
  };
  for (const kind of ["accept", "reject", "discuss"] as const) {
    node(`${kind}Decision`).onclick = () => {
      if (state?.pending) void act({ kind, id: state.pending.id });
    };
  }
  node("useTemplate").onclick = () => {
    void act({ kind: "template" });
  };
  invitation.onsubmit = (event) => {
    event.preventDefault();
    participate();
  };
  planForm.onsubmit = (event) => {
    event.preventDefault();
    if (!planForm.reportValidity()) return;
    try {
      const plan: unknown = JSON.parse(node<HTMLTextAreaElement>("manualPlan").value);
      const reason = node<HTMLInputElement>("planReason").value.trim();
      if (!reason) return;
      void act({ kind: "plan", plan, reason });
    } catch {
      notice.textContent = "The plan must be valid JSON. Your assignment is retained.";
    }
  };
  function resolve(kind: "resolve" | "issue") {
    if (!resolution.reportValidity()) return;
    const text = node<HTMLTextAreaElement>("resolutionText").value.trim();
    if (text) void act({ kind, text });
  }
  resolution.onsubmit = (event) => {
    event.preventDefault();
    resolve("resolve");
  };
  node("raiseIssue").onclick = () => resolve("issue");
  return {
    /** Apply only committed snapshots, without replacing an unsent brief refinement. */
    observe(next: DirectionView): void {
      const previousPending = state?.pending?.id;
      state = next;
      root.dataset.mode = next.mode;
      if (!dirty)
        for (const key of ["format", "intent", "audience", "constraints"] as const)
          fields[key].value = next.brief[key];
      limit.value = String(next.limit);
      mode.value = next.mode;
      node("modeHelp").textContent = descriptions[next.mode];
      node("saveBrief").textContent = "Refine brief";
      node("directionStatus").textContent =
        `${next.status} · ${next.used}/${next.limit} generations · revision ${next.revision}`;
      pending.hidden = !next.pending;
      node("pendingLabel").textContent = next.pending?.label ?? "";
      preview.textContent = next.pending?.preview ?? "";
      if (previousPending !== next.pending?.id) {
        preview.hidden = true;
        node("previewDecision").setAttribute("aria-expanded", "false");
      }
      const plan = node("directionPlan");
      plan.replaceChildren();
      for (const step of next.plan) {
        const item = document.createElement("li");
        item.textContent = `${step.owner}: ${step.deliverable} · ${step.criteria}${step.consult ? ` · consult ${step.consult}` : ""} · limit ${step.limit}${step.needs.length ? ` · after ${step.needs.join(", ")}` : ""}`;
        plan.append(item);
      }
      stageChoices();
      renderOffers();
      availability();
    },
    dirty: () => dirty,
    available(value: boolean, toolSupport = false): void {
      enabled = value;
      teamTools = toolSupport;
      availability();
    },
    reset(): void {
      state = undefined;
      delete root.dataset.mode;
      dirty = false;
      briefForm.reset();
      for (const field of Object.values(fields)) field.setCustomValidity("");
      planForm.reset();
      invitation.reset();
      stageChoices();
      renderOffers();
      resolution.reset();
      pending.hidden = true;
      preview.textContent = "";
      node("directionPlan").replaceChildren();
      node("directionStatus").textContent = "Start with a brief";
      node("saveBrief").textContent = "Use brief";
      mode.value = "collaborative";
      node("modeHelp").textContent = descriptions.collaborative;
      notice.textContent = "";
      availability();
    },
  };
}
