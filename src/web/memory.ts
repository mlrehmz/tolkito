import type { MemoryAction, MemoryView } from "../context/types.js";

/** Projects committed creator-owned memory; the service validates scope and revisions. */
export function memoryControls(root: HTMLElement, send: (action: MemoryAction) => Promise<void>) {
  function node<T extends HTMLElement>(id: string): T {
    const found = root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(`Missing memory control: ${id}`);
    return found;
  }
  const form = node<HTMLFormElement>("memoryForm"),
    kind = node<HTMLSelectElement>("memoryKind"),
    section = node<HTMLInputElement>("memorySection"),
    text = node<HTMLTextAreaElement>("memoryText"),
    links = node<HTMLInputElement>("memoryLinks"),
    uncertainty = node<HTMLInputElement>("memoryUncertainty"),
    counterexample = node<HTMLInputElement>("memoryCounterexample"),
    optOut = node<HTMLInputElement>("memoryOptOut"),
    followUp = node<HTMLInputElement>("memoryFollowUp"),
    explore = node<HTMLInputElement>("memoryExplore"),
    sources = node("memorySources"),
    notice = node("memoryNotice");
  let enabled = false;
  let editing = "";
  let followedUp = false;
  function available(value: boolean) {
    enabled = value;
    for (const control of root.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement
    >("input, button, select, textarea")) {
      if (control.id !== "memoryToggle") control.disabled = !enabled;
    }
  }
  function reference() {
    node("referenceHelp").hidden = kind.value !== "reference";
    node("saveMemory").textContent =
      kind.value === "reference" ? "Approve reference" : "Save memory";
  }
  function clearDraft() {
    editing = "";
    form.reset();
    reference();
  }
  node("memoryToggle").onclick = () => {
    const body = node("memoryBody");
    body.hidden = !body.hidden;
    node("memoryToggle").setAttribute("aria-expanded", String(!body.hidden));
  };
  kind.onchange = reference;
  node("newMemory").onclick = clearDraft;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!enabled || !form.reportValidity()) return;
    notice.textContent = "";
    void send({
      kind: "save",
      id: editing || crypto.randomUUID(),
      source: kind.value as MemoryView["sources"][number]["kind"],
      section: section.value.trim(),
      text: text.value.trim(),
      links: links.value
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
      ...(uncertainty.value.trim() ? { uncertainty: uncertainty.value.trim() } : {}),
      ...(counterexample.value.trim() ? { counterexample: counterexample.value.trim() } : {}),
    });
  };
  node<HTMLFormElement>("memorySettings").onsubmit = (event) => {
    event.preventDefault();
    if (enabled)
      void send({
        kind: "settings",
        explore: explore.checked,
        optOut: optOut.checked,
        followUp: followUp.checked,
      });
  };
  function observe(view: MemoryView) {
    optOut.checked = view.optOut;
    followUp.checked = view.followUp;
    explore.checked = view.explore;
    if (!view.followUp || view.optOut) notice.textContent = "";
    else if (
      !followedUp &&
      view.sources.some((source) => ["preference", "taste"].includes(source.kind))
    ) {
      notice.textContent =
        "Does this profile still fit? Edit or remove a source, or explore outside your profile.";
      followedUp = true;
    }
    sources.replaceChildren();
    for (const source of view.sources) {
      const item = document.createElement("section");
      item.dataset.source = source.id;
      const title = document.createElement("b"),
        body = document.createElement("pre");
      title.textContent = `${source.kind} · ${source.section} · revision ${source.revision}`;
      body.textContent = [
        `Source · ${source.id}`,
        `Scope · ${source.scope} · cursor ${source.cursor}`,
        source.text,
        `Links · ${source.links.join(", ") || "None"}`,
        `Dependencies · ${JSON.stringify(source.dependencies)}`,
        `Uncertainty · ${source.uncertainty || "Not recorded"}`,
        `Counterexample · ${source.counterexample || "Not recorded"}`,
        source.localOnly ? "Local only · external transfer prohibited" : "",
        source.disputed ? "Disputed · requires clarification" : "",
        source.kind === "reference" ? "External claims require verification" : "",
      ]
        .filter(Boolean)
        .join("\n");
      const edit = document.createElement("button"),
        remove = document.createElement("button");
      edit.type = remove.type = "button";
      edit.textContent = "Edit source";
      edit.onclick = () => {
        editing = source.id;
        kind.value = source.kind;
        section.value = source.section;
        text.value = source.kind === "reference" ? "" : source.text;
        links.value = source.links.join(", ");
        uncertainty.value = source.uncertainty ?? "";
        counterexample.value = source.counterexample ?? "";
        reference();
        text.focus();
      };
      remove.textContent = "Remove source";
      remove.onclick = () => {
        if (
          enabled &&
          window.confirm(
            "Remove this source and its active derived context? Saved provider or backup copies may remain.",
          )
        )
          void send({ kind: "remove", id: source.id, confirm: true });
      };
      item.append(title, body, edit, remove);
      sources.append(item);
    }
    if (!view.sources.length) sources.textContent = "No saved memory sources.";
    available(enabled);
  }
  available(false);
  return {
    available,
    observe,
    reset() {
      sources.replaceChildren();
      clearDraft();
      node<HTMLFormElement>("memorySettings").reset();
      notice.textContent = "";
    },
  };
}
