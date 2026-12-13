/** The layout owns only DOM geometry and reading preferences. */
export function bindLayout(
  workspace: HTMLElement,
  element: <T extends HTMLElement>(id: string) => T,
) {
  /** Adjustable panels and reading preferences are independent of the transport. */
  const project = element("project"),
    room = element("room"),
    draft = element("draft"),
    tabs = element("tabs");
  const projectView = element<HTMLInputElement>("projectView"),
    roomView = element<HTMLInputElement>("roomView"),
    draftView = element<HTMLInputElement>("draftView");
  const projectSplit = element<HTMLButtonElement>("projectSplit"),
    split = element<HTMLButtonElement>("split");
  const theme = element<HTMLSelectElement>("theme"),
    face = element<HTMLSelectElement>("face"),
    size = element<HTMLInputElement>("size"),
    alpha = element<HTMLInputElement>("alpha");
  let fraction = 0.66,
    projectHeight = 98;
  function layout() {
    const mobile = innerWidth <= 740,
      both = roomView.checked && draftView.checked;
    project.hidden = !projectView.checked;
    room.hidden = !roomView.checked;
    draft.hidden = !draftView.checked;
    roomView.disabled = !draftView.checked;
    draftView.disabled = !roomView.checked;
    if (!both) document.body.classList.toggle("showDraft", !roomView.checked);
    tabs.hidden = !mobile || !both;
    const gap = innerWidth <= 1000 ? 0 : 16;
    const height = Math.min(
      Math.max(projectHeight, mobile ? 52 : 65),
      Math.max(65, workspace.clientHeight - 300),
    );
    workspace.style.gridTemplateRows = `${project.hidden ? "" : `${height}px `}${tabs.hidden ? "" : "36px "}minmax(0,1fr)`;
    workspace.style.gridTemplateColumns =
      mobile || !both
        ? "minmax(0,1fr)"
        : `minmax(300px,${fraction}fr) minmax(260px,${1 - fraction}fr)`;
    projectSplit.hidden = project.hidden;
    projectSplit.style.top = `${project.offsetTop + project.offsetHeight + gap / 2 - 7}px`;
    projectSplit.style.left = `${workspace.clientWidth / 2 - 26}px`;
    split.hidden = mobile || !both;
    split.style.left = `${room.offsetLeft + room.offsetWidth + gap / 2 - 7}px`;
    split.style.top = `${room.offsetTop + room.offsetHeight / 2 - 26}px`;
    projectSplit.setAttribute("aria-label", `Resize project, ${Math.round(height)} pixels high`);
    split.setAttribute(
      "aria-label",
      `Resize conversation and output, ${Math.round(fraction * 100)} percent conversation`,
    );
  }
  function selectPanel(output: boolean) {
    document.body.classList.toggle("showDraft", output);
    element("roomTab").setAttribute("aria-selected", String(!output));
    element("draftTab").setAttribute("aria-selected", String(output));
  }
  element("roomTab").onclick = () => selectPanel(false);
  element("draftTab").onclick = () => selectPanel(true);
  for (const grip of [projectSplit, split]) {
    const horizontal = grip === projectSplit;
    let previous = 0;
    const move = (delta: number) => {
      if (horizontal) projectHeight += delta;
      else
        fraction = Math.max(
          0.35,
          Math.min(0.75, fraction + delta / (room.offsetWidth + draft.offsetWidth)),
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
    grip.onkeydown = (event) => {
      const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      move(event.key === keys[0] ? -16 : 16);
    };
  }
  function customize() {
    document.documentElement.dataset.theme = theme.value;
    workspace.style.setProperty("--reading", face.value);
    workspace.style.setProperty("--scale", String(Number(size.value) / 100));
    workspace.style.setProperty("--opacity", `${alpha.value}%`);
    layout();
  }
  element("preferences").oninput = customize;
  element("restore").onclick = () => {
    projectView.checked = roomView.checked = draftView.checked = true;
    theme.value = "system";
    face.selectedIndex = 0;
    size.value = alpha.value = "100";
    fraction = 0.66;
    projectHeight = 98;
    selectPanel(false);
    customize();
  };
  window.addEventListener("resize", layout);
  customize();
  return layout;
}
