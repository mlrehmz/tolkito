/** The layout owns only DOM geometry and reading preferences. */
export function bindLayout(
  workspace: HTMLElement,
  element: <T extends HTMLElement>(id: string) => T,
  initial?: string,
  persist?: (settings: string) => void,
) {
  const project = element("project"),
    room = element("room"),
    draft = element("draft"),
    tabs = element("tabs"),
    roomTab = element<HTMLButtonElement>("roomTab"),
    draftTab = element<HTMLButtonElement>("draftTab"),
    status = element("layoutStatus");
  const projectView = element<HTMLInputElement>("projectView"),
    roomView = element<HTMLInputElement>("roomView"),
    draftView = element<HTMLInputElement>("draftView");
  const projectSplit = element<HTMLButtonElement>("projectSplit"),
    split = element<HTMLButtonElement>("split");
  const theme = element<HTMLSelectElement>("theme"),
    face = element<HTMLSelectElement>("face"),
    size = element<HTMLInputElement>("size"),
    alpha = element<HTMLInputElement>("alpha");
  const roomClose = element<HTMLButtonElement>("roomClose"),
    draftClose = element<HTMLButtonElement>("draftClose"),
    roomMove = element<HTMLButtonElement>("roomMove"),
    draftMove = element<HTMLButtonElement>("draftMove"),
    roomFocus = element<HTMLButtonElement>("roomFocus"),
    draftFocus = element<HTMLButtonElement>("draftFocus");
  let fraction = 0.66,
    projectHeight = 98,
    order: "room" | "draft" = "room",
    selected: "room" | "draft" = "room",
    focused: "room" | "draft" | undefined;

  function restoreInitial(raw: string | undefined) {
    if (!raw || new TextEncoder().encode(raw).length > 512) return;
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== "object") return;
      const x = v as Record<string, unknown>;
      const number = (value: unknown, min: number, max: number) =>
        typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
      if (
        x.version !== 1 ||
        typeof x.project !== "boolean" ||
        typeof x.room !== "boolean" ||
        typeof x.draft !== "boolean" ||
        (!x.room && !x.draft) ||
        (x.order !== "room" && x.order !== "draft") ||
        (x.selected !== "room" && x.selected !== "draft") ||
        !number(x.fraction, 0.35, 0.75) ||
        !number(x.projectHeight, 52, 2000) ||
        !["system", "light", "dark"].includes(String(x.theme)) ||
        !["system-ui", "Georgia, serif"].includes(String(x.face)) ||
        !number(x.size, 100, 150) ||
        !number(x.alpha, 70, 100)
      )
        return;
      projectView.checked = x.project;
      roomView.checked = x.room;
      draftView.checked = x.draft;
      order = x.order;
      selected = x.selected;
      fraction = x.fraction as number;
      projectHeight = x.projectHeight as number;
      theme.value = String(x.theme);
      face.value = String(x.face);
      size.value = String(x.size);
      alpha.value = String(x.alpha);
    } catch {
      /* Ignore invalid persisted preferences. */
    }
  }
  function save() {
    const value = JSON.stringify({
      version: 1,
      project: projectView.checked,
      room: roomView.checked,
      draft: draftView.checked,
      order,
      selected,
      fraction,
      projectHeight,
      theme: theme.value,
      face: face.value,
      size: Number(size.value),
      alpha: Number(alpha.value),
    });
    if (new TextEncoder().encode(value).length <= 512) persist?.(value);
  }
  function layout() {
    const mobile = innerWidth <= 740,
      both = roomView.checked && draftView.checked;
    if (!roomView.checked) selected = "draft";
    if (!draftView.checked) selected = "room";
    project.hidden = !projectView.checked || !!focused;
    room.hidden = !roomView.checked || focused === "draft";
    draft.hidden = !draftView.checked || focused === "room";
    roomView.disabled = !draftView.checked || !!focused;
    draftView.disabled = !roomView.checked || !!focused;
    roomClose.disabled = !draftView.checked || !!focused;
    draftClose.disabled = !roomView.checked || !!focused;
    roomMove.disabled = draftMove.disabled = !!focused;
    roomFocus.setAttribute("aria-pressed", String(focused === "room"));
    draftFocus.setAttribute("aria-pressed", String(focused === "draft"));
    roomFocus.setAttribute("aria-label", focused === "room" ? "Exit focus" : "Focus Conversation");
    draftFocus.setAttribute("aria-label", focused === "draft" ? "Exit focus" : "Focus Output");
    roomMove.setAttribute(
      "aria-label",
      order === "room" ? "Move Conversation after Output" : "Move Conversation before Output",
    );
    draftMove.setAttribute(
      "aria-label",
      order === "room" ? "Move Output before Conversation" : "Move Output after Conversation",
    );
    document.body.classList.toggle("showDraft", (focused ?? selected) === "draft");
    roomTab.setAttribute("aria-selected", String(selected === "room"));
    draftTab.setAttribute("aria-selected", String(selected === "draft"));
    roomTab.tabIndex = selected === "room" ? 0 : -1;
    draftTab.tabIndex = selected === "draft" ? 0 : -1;
    roomTab.hidden = !roomView.checked;
    draftTab.hidden = !draftView.checked;
    tabs.hidden = !mobile || !both || !!focused;
    const gap = innerWidth <= 1000 ? 0 : 16;
    const height = Math.min(
      Math.max(projectHeight, mobile ? 52 : 96),
      Math.max(65, workspace.clientHeight - 300),
    );
    workspace.style.gridTemplateRows = `${project.hidden ? "" : `${height}px `}${tabs.hidden ? "" : "36px "}minmax(0,1fr)`;
    workspace.style.gridTemplateColumns =
      mobile || !both || focused
        ? "minmax(0,1fr)"
        : order === "room"
          ? `minmax(300px,${fraction}fr) minmax(260px,${1 - fraction}fr)`
          : `minmax(260px,${1 - fraction}fr) minmax(300px,${fraction}fr)`;
    projectSplit.hidden = project.hidden;
    projectSplit.style.top = `${project.offsetTop + project.offsetHeight + gap / 2 - 7}px`;
    projectSplit.style.left = `${workspace.clientWidth / 2 - 26}px`;
    split.hidden = mobile || !both || !!focused;
    const first = order === "room" ? room : draft;
    split.style.left = `${first.offsetLeft + first.offsetWidth + gap / 2 - 7}px`;
    split.style.top = `${first.offsetTop + first.offsetHeight / 2 - 26}px`;
    projectSplit.setAttribute("aria-label", `Resize project, ${Math.round(height)} pixels high`);
    split.setAttribute(
      "aria-label",
      `Resize conversation and output, ${Math.round(fraction * 100)} percent conversation`,
    );
  }
  function applyOrder() {
    // Preserve editor selection and independent scroll even when a browser blurs a moved node.
    const active = document.activeElement as HTMLElement | null;
    const input =
      active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
        ? active
        : undefined;
    const start = input?.selectionStart,
      end = input?.selectionEnd,
      direction = input?.selectionDirection;
    const scrolls = [element("feed"), element("script"), element("scriptBody")].map(
      (node) => [node, node.scrollTop] as const,
    );
    if (order === "room") {
      workspace.insertBefore(room, draft);
      tabs.insertBefore(roomTab, draftTab);
    } else {
      workspace.insertBefore(draft, room);
      tabs.insertBefore(draftTab, roomTab);
    }
    if (active && document.activeElement !== active && !active.closest("[hidden]"))
      active.focus({ preventScroll: true });
    if (input && start !== null && start !== undefined && end !== null && end !== undefined)
      input.setSelectionRange(start, end, direction ?? undefined);
    for (const [node, top] of scrolls) node.scrollTop = top;
  }
  function selectPanel(value: "room" | "draft") {
    selected = value;
    layout();
    save();
  }
  roomTab.onclick = () => selectPanel("room");
  draftTab.onclick = () => selectPanel("draft");
  tabs.onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const panels = order === "room" ? (["room", "draft"] as const) : (["draft", "room"] as const);
    const rtl = getComputedStyle(tabs).direction === "rtl";
    const next =
      event.key === "Home"
        ? panels[0]
        : event.key === "End"
          ? panels[1]
          : event.key === "ArrowRight"
            ? panels[rtl ? 0 : 1]
            : panels[rtl ? 1 : 0];
    selectPanel(
      next === selected && event.key.startsWith("Arrow")
        ? selected === "room"
          ? "draft"
          : "room"
        : next,
    );
    (selected === "room" ? roomTab : draftTab).focus();
  };
  function close(which: "room" | "draft") {
    if (focused) return;
    if (which === "room" && draftView.checked) roomView.checked = false;
    else if (which === "draft" && roomView.checked) draftView.checked = false;
    else return;
    layout();
    save();
    element<HTMLButtonElement>("layout").focus();
    status.textContent = `${which === "room" ? "Conversation" : "Output"} closed. Reopen in Reading and layout.`;
  }
  roomClose.onclick = () => close("room");
  draftClose.onclick = () => close("draft");
  function movePanel() {
    order = order === "room" ? "draft" : "room";
    applyOrder();
    layout();
    save();
    status.textContent = "Panel order changed.";
  }
  roomMove.onclick = movePanel;
  draftMove.onclick = movePanel;
  function toggleFocus(which: "room" | "draft") {
    focused = focused === which ? undefined : which;
    layout();
    status.textContent = focused
      ? `${which === "room" ? "Conversation" : "Output"} focused.`
      : "Focus mode exited.";
  }
  roomFocus.onclick = () => toggleFocus("room");
  draftFocus.onclick = () => toggleFocus("draft");
  for (const grip of [projectSplit, split]) {
    const horizontal = grip === projectSplit;
    let previous = 0;
    const move = (delta: number) => {
      if (horizontal)
        projectHeight = Math.max(
          innerWidth <= 740 ? 52 : 96,
          Math.min(2000, project.offsetHeight + delta),
        );
      else
        fraction = Math.max(
          0.35,
          Math.min(
            0.75,
            fraction + (order === "room" ? delta : -delta) / (room.offsetWidth + draft.offsetWidth),
          ),
        );
      layout();
    };
    grip.onpointerdown = (event) => {
      grip.setPointerCapture(event.pointerId);
      previous = horizontal ? event.clientY : event.clientX;
    };
    grip.onpointermove = (event) => {
      if (!grip.hasPointerCapture(event.pointerId)) return;
      const current = horizontal ? event.clientY : event.clientX;
      move(current - previous);
      previous = current;
    };
    grip.onpointerup = () => save();
    grip.onkeydown = (event) => {
      const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      move(event.key === keys[0] ? -16 : 16);
      save();
    };
  }
  function customize() {
    document.documentElement.dataset.theme = theme.value;
    workspace.style.setProperty("--reading", face.value);
    workspace.style.setProperty("--scale", String(Number(size.value) / 100));
    workspace.style.setProperty("--opacity", `${alpha.value}%`);
    layout();
  }
  element("preferences").oninput = () => {
    customize();
    save();
  };
  element("restore").onclick = () => {
    projectView.checked = roomView.checked = draftView.checked = true;
    theme.value = "system";
    face.selectedIndex = 0;
    size.value = alpha.value = "100";
    fraction = 0.66;
    projectHeight = 98;
    order = "room";
    selected = "room";
    focused = undefined;
    applyOrder();
    customize();
    save();
  };
  restoreInitial(initial);
  applyOrder();
  window.addEventListener("resize", layout);
  customize();
  return layout;
}
