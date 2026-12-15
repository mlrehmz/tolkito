import type { Choice, EvaluationAction, RecoveryComponent } from "../evolution/evaluation.js";
import type { Request, Result } from "../studio/contracts.js";

type Query = Extract<Request, { op: "evaluation" | "releases" | "restorePreview" }>;
type LocalQuery = Query extends infer R ? (R extends Query ? Omit<R, "scope"> : never) : never;
const dimensions = ["Originality", "Coherence", "Brief adherence", "Personal preference"] as const;
export function evaluationControls(
  dialog: HTMLDialogElement,
  send: (a: EvaluationAction) => Promise<void>,
  dispose: (id: string) => Promise<void>,
  read: (q: LocalQuery) => Promise<Result | undefined>,
) {
  const panel = dialog.querySelector<HTMLElement>("#evaluationContent");
  if (!panel) throw Error("Missing evaluation panel");
  const content = panel;
  let epoch = 0;
  let selected = "";
  function close() {
    epoch++;
    content.replaceChildren();
    dialog.close();
  }
  function open() {
    if (!dialog.open) dialog.showModal();
  }
  dialog.addEventListener("close", () => {
    epoch++;
    content.replaceChildren();
  });
  dialog.querySelector("button")?.addEventListener("click", close);
  function button(parent: HTMLElement, label: string, run: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = run;
    parent.append(button);
    return button;
  }
  function paragraph(parent: HTMLElement, text: string, pre = false) {
    const node = document.createElement(pre ? "pre" : "p");
    node.textContent = text;
    node.dir = "auto";
    parent.append(node);
  }
  function chooser(label: string) {
    const wrapper = document.createElement("label"),
      select = document.createElement("select");
    wrapper.textContent = label + " ";
    select.required = true;
    select.setAttribute("aria-label", label);
    for (const v of ["", "A", "B", "Tie", "Neither"]) {
      const option = document.createElement("option");
      option.value = v;
      option.textContent = v || "Choose";
      select.append(option);
    }
    wrapper.append(select);
    return { wrapper, select };
  }
  async function request(query: LocalQuery) {
    const requested = ++epoch;
    open();
    content.textContent = "Loading…";
    try {
      const result = await read(query);
      if (requested !== epoch) return;
      content.replaceChildren();
      if (result?.kind === "blind") {
        button(content, "Dispose blind comparison", () => {
          if (window.confirm("Dispose of the comparison and its judgments?"))
            void dispose(result.id).then(close);
        });

        for (const sample of result.cases) {
          const group = document.createElement("section");
          content.append(group);
          paragraph(group, sample.input, true);
          paragraph(group, "A\n" + sample.a, true);
          paragraph(group, "B\n" + sample.b, true);
          if (sample.judged) {
            paragraph(group, "Judgment recorded");
            continue;
          }
          const form = document.createElement("form");
          const fields = ["Overall choice", ...dimensions].map(chooser);
          form.append(...fields.map((field) => field.wrapper));
          const note = document.createElement("textarea");
          note.setAttribute("aria-label", "Judgment note");
          note.maxLength = 2048;
          const hard = document.createElement("input");
          hard.type = "checkbox";
          const label = document.createElement("label");
          label.append(hard, " Hard constraint failed");
          const save = document.createElement("button");
          save.textContent = "Record judgment";
          form.append(note, label, save);
          group.append(form);
          form.onsubmit = async (event) => {
            event.preventDefault();
            const [overall, ...scores] = fields.map((f) => f.select.value as Choice);
            if (!overall || scores.some((s) => !s)) return;
            save.disabled = true;
            await send({
              kind: "judge",
              id: result.id,
              caseId: sample.id,
              choice: overall,
              dimensions: scores as [Choice, Choice, Choice, Choice],
              note: note.value,
              hardFailure: hard.checked,
            });
            if (requested === epoch) await request(query);
          };
        }
      } else if (result?.kind === "revealed") {
        const { study, report } = result;
        paragraph(
          content,
          `Variant wins ${report.wins} · baseline wins ${report.losses} · ties ${report.ties} · neither ${report.neither} · hard failures ${report.hardFailures}`,
        );
        paragraph(
          content,
          `Hypothesis · ${study.proposal.hypothesis}\nProtected criteria · ${study.proposal.plan.protected}\nRisk · ${study.proposal.risk}\nFrozen stable version ${study.baseline.version} · current ${result.current}`,
          true,
        );
        const protectedLosses: string[] = [];
        for (const [caseIndex, sample] of report.cases.entries()) {
          const baselineChoice = sample.variantChoice === "A" ? "B" : "A";
          const losingDimensions = dimensions.filter((_, index) => {
            const choice = sample.judgment.dimensions[index];
            return choice === baselineChoice || choice === "Neither";
          });
          if (losingDimensions.length)
            protectedLosses.push(`Case ${caseIndex + 1}: ${losingDimensions.join(", ")}`);
          paragraph(
            content,
            `Case · ${sample.input}\nVariant was ${sample.variantChoice}\nChoice ${sample.judgment.choice} · ${sample.judgment.note}\n${dimensions.map((label, i) => `${label} · ${sample.judgment.dimensions[i]}`).join("\n")}\n${sample.judgment.hardFailure ? "Hard failure\n" : ""}Tokens ${sample.tokens.join(" / ")} · duration ${Math.round(sample.elapsedMs ?? 0)} ms\nBaseline\n${sample.baseline}\nVariant\n${sample.variant}`,
            true,
          );
        }
        if (protectedLosses.length)
          paragraph(
            content,
            `Review before promotion. Baseline-favoring or Neither dimensions: ${protectedLosses.join("; ")}. Address these tradeoffs in the required promotion reason. A comparison alone does not establish improvement.`,
          );
        if (result.eligible)
          confirmation(
            "Promote reviewed version",
            (reason) => ({
              kind: "promote",
              id: study.id,
              base: study.baseline.version,
              candidate: study.variant.version,
              reason,
            }),
            () => request(query),
          );
        else paragraph(content, "This evidence cannot authorize promotion.");
      } else if (result?.kind === "releases") {
        for (const release of result.view.releases) {
          const current = result.view.selections.find((pin) => pin.role === release.pin.role);
          if (!current) continue;
          paragraph(
            content,
            `${release.pin.role} · release ${release.pin.version} · selected ${current.version}\n${release.reason}\n${release.reproducible ? "Evidence retained" : "Evidence unavailable for reproduction"}`,
            true,
          );
          if (
            current.version !== release.pin.version &&
            !result.view.blocked.some(
              (p) => p.role === release.pin.role && p.version === release.pin.version,
            )
          )
            confirmation(
              "Activate in this project",
              (reason) => ({
                kind: "activate",
                role: release.pin.role,
                version: release.pin.version,
                expected: current.version,
                reason,
              }),
              () => request(query),
            );
          button(
            content,
            `Preview restore to ${release.previous.role} v${release.previous.version}`,
            () =>
              void request({
                op: "restorePreview",
                role: release.previous.role,
                version: release.previous.version,
              }),
          );
          confirmation(
            "Confirm quarantine",
            (reason) => ({
              kind: "quarantine",
              role: release.pin.role,
              version: release.pin.version,
              reason,
            }),
            () => request(query),
          );
          if (release.pin.validatedLessons.length)
            confirmation(
              "Dispute lesson guidance",
              (reason) => ({
                kind: "dispute",
                role: release.pin.role,
                version: release.pin.version,
                reason,
              }),
              () => request(query),
            );
        }
        if (!result.view.releases.length) paragraph(content, "No promoted versions.");
      } else if (result?.kind === "restorePreview") {
        const { current, target, blocked, mixedComponents, combination, recoversBaseline } =
          result.view;
        paragraph(
          content,
          `Current version ${current.version}\n${current.brief}\n\nRestore version ${target.version}\n${target.brief}\n\nSkills · ${target.skills.map((s) => `${s.id}@${s.version}`).join(", ")}\n${mixedComponents}. Experience remains available.`,
          true,
        );
        if (combination)
          paragraph(
            content,
            `Selective preview · fresh comparison required\n${JSON.stringify(combination.changes, null, 2)}`,
            true,
          );
        const fields = document.createElement("fieldset");
        const legend = document.createElement("legend");
        legend.textContent = "Preview individual components";
        fields.append(legend);
        const checklist = (
          [
            "persona",
            "instructions",
            "strategies",
            "examples",
            "skills",
            "validatedLessons",
          ] as RecoveryComponent[]
        ).map((key) => {
          const label = document.createElement("label"),
            checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.checked = combination?.components?.includes(key) ?? false;
          label.append(checkbox, key);
          fields.append(label);
          return { key, checkbox };
        });
        content.append(fields);
        button(content, "Preview selected components", () => {
          const components = checklist.filter((c) => c.checkbox.checked).map((c) => c.key);
          if (components.length)
            void request({
              op: "restorePreview",
              role: target.role,
              version: target.version,
              components,
            });
        });
        if (blocked) paragraph(content, "This version is unavailable.");
        else if (!combination && (current.version !== target.version || recoversBaseline)) {
          confirmation(
            "Restore this version",
            (reason) => ({
              kind: "restore",
              role: target.role,
              version: target.version,
              expected: current.version,
              reason,
            }),
            () => request({ op: "releases" }),
          );
          confirmation(
            "Record rollback recommendation",
            (reason) => ({
              kind: "recommend",
              role: target.role,
              version: target.version,
              expected: current.version,
              reason,
            }),
            () => request({ op: "releases" }),
          );
        }
      } else paragraph(content, "Evaluation unavailable. Refresh the experiment and try again.");
    } catch {
      if (requested === epoch) content.textContent = "Could not load evaluation.";
    }
  }
  function confirmation(
    label: string,
    action: (reason: string) => EvaluationAction,
    refresh: () => Promise<void>,
  ) {
    const form = document.createElement("form");
    const note = document.createElement("input");
    note.setAttribute("aria-label", label + " reason");
    note.required = true;
    note.maxLength = 2048;
    const save = document.createElement("button");
    save.textContent = label;
    form.append(note, save);
    content.append(form);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!note.value.trim()) return;
      const token = epoch;
      save.disabled = true;
      await send(action(note.value));
      if (token === epoch) await refresh();
    };
  }
  return {
    async launch(id: string, start: boolean) {
      selected = id;
      if (start) await send({ kind: "start", id });
      if (selected === id) await request({ op: "evaluation", id });
    },
    releases: () => request({ op: "releases" }),
    close() {
      selected = "";
      close();
    },
  };
}
