// Pure sizing policy. All dimensions are CSS pixels, fraction is the conversation share.
function panelSizes({
  mode,
  mobile,
  top,
  both,
  showProject,
  compact,
  width,
  gap,
  viewportHeight,
  projectWidth,
  projectHeight,
  fraction,
}) {
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  const sidebar = !top && showProject;
  const pair = both && !mobile;
  const left = clamp(
    projectWidth ?? (mode === "precision" ? 215 : width * 0.19),
    210,
    width - (pair ? 710 : 390),
  );
  const available = width - (sidebar ? left + gap : 0) - (pair ? gap : 0);
  const share =
    fraction ?? (compact ? 0.55 : mode === "living" ? 0.66 : mode === "precision" ? 0.5 : 0.568);
  const center = clamp(available * share, 350, available - 300);
  const height = clamp(
    projectHeight ?? (mobile ? 52 : compact ? 65 : 98),
    mobile ? 52 : 65,
    viewportHeight - 360,
  );

  return { sidebar, pair, left, center, height };
}
function tracks(sizes) {
  return [...sizes.map((size) => `${size}px`), "minmax(0,1fr)"].join(" ");
}
window.mountLayout = function mountLayout({ mode, $, workspace, project, room, draft, tabs }) {
  $("draftTab").onclick = () => document.body.classList.add("showDraft");
  $("roomTab").onclick = () => document.body.classList.remove("showDraft");

  let projectWidth, projectHeight, fraction;
  function layout() {
    const mobile = innerWidth <= 740;
    const top = innerWidth <= 1000 || mode === "living";
    const both = $("roomView").checked && $("draftView").checked;
    project.hidden = !$("projectView").checked;
    room.hidden = !$("roomView").checked;
    draft.hidden = !$("draftView").checked;
    $("roomView").disabled = draft.hidden;
    $("draftView").disabled = room.hidden;
    if (!both) document.body.classList.toggle("showDraft", room.hidden);
    tabs.hidden = !both || !mobile;
    const style = getComputedStyle(workspace);
    const gap = parseFloat(style.columnGap) || 0;
    const width = workspace.clientWidth - 2 * parseFloat(style.paddingLeft);
    const { sidebar, pair, left, center, height } = panelSizes({
      mode,
      mobile,
      top,
      both,
      compact: innerWidth <= 1000,
      showProject: !project.hidden,
      width,
      gap,
      viewportHeight: workspace.clientHeight,
      projectWidth,
      projectHeight,
      fraction,
    });
    const columns = [];
    if (sidebar) columns.push(left);
    if (pair) columns.push(center);
    const rows = [];
    if (top && !project.hidden) rows.push(height);
    if (!tabs.hidden) rows.push(36);
    workspace.style.gridTemplateColumns = tracks(columns);
    workspace.style.gridTemplateRows = tracks(rows);
    const bar = $("projectSplit");
    bar.hidden = project.hidden;
    bar.classList.toggle("horizontal", top);
    bar.style.left = `${
      top ? workspace.clientWidth / 2 - 26 : project.offsetLeft + project.offsetWidth + gap / 2 - 7
    }px`;
    bar.style.top = `${top ? project.offsetTop + height + gap / 2 - 7 : workspace.clientHeight / 2 - 26}px`;
    const split = $("split");
    split.hidden = !pair;
    split.style.left = `${room.offsetLeft + room.offsetWidth + gap / 2 - 7}px`;
    split.style.top = `${room.offsetTop + room.offsetHeight / 2 - 26}px`;
  }
  function moveGrip(grip, delta) {
    if (grip === $("split"))
      fraction = (room.offsetWidth + delta) / (room.offsetWidth + draft.offsetWidth);
    else if (grip.classList.contains("horizontal")) projectHeight = project.offsetHeight + delta;
    else projectWidth = project.offsetWidth + delta;
    layout();
  }
  for (const grip of document.querySelectorAll(".grip")) {
    let previous;
    const coordinate = (e) => (grip.classList.contains("horizontal") ? e.clientY : e.clientX);
    grip.onpointerdown = (e) => {
      grip.setPointerCapture(e.pointerId);
      previous = coordinate(e);
    };
    grip.onpointermove = (e) => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      moveGrip(grip, coordinate(e) - previous);
      previous = coordinate(e);
    };
    grip.onkeydown = (e) => {
      const keys = grip.classList.contains("horizontal")
        ? ["ArrowUp", "ArrowDown"]
        : ["ArrowLeft", "ArrowRight"];
      if (!keys.includes(e.key)) return;
      e.preventDefault();
      moveGrip(grip, e.key === keys[0] ? -16 : 16);
    };
  }
  function customize() {
    workspace.style.setProperty("--reading", $("face").selectedIndex ? $("face").value : "");
    workspace.style.setProperty("--scale", $("size").value / 100);
    workspace.style.setProperty(
      "--surface",
      $("alpha").value === "100"
        ? ""
        : `color-mix(in srgb,var(--panel) ${$("alpha").value}%,transparent)`,
    );
    layout();
  }
  $("preferences").oninput = customize;
  $("restore").onclick = () => {
    for (const input of $("preferences").querySelectorAll("input")) {
      if (input.type === "checkbox") input.checked = true;
      else input.value = input.defaultValue;
    }
    $("face").selectedIndex = 0;
    projectWidth = projectHeight = fraction = undefined;
    document.body.classList.remove("showDraft");
    customize();
  };
  window.addEventListener("resize", layout);
  layout();
};
