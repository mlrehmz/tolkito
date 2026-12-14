type Session = { id: string; title: string };
const get = (id: string) => document.getElementById(id) as HTMLElement;
export function sessionUi(json: (path: string, data: unknown) => Promise<Response>) {
  const dialog = document.createElement("dialog");
  const form = document.createElement("form"),
    input = document.createElement("input"),
    label = document.createElement("label"),
    save = document.createElement("button"),
    cancel = document.createElement("button");
  input.required = true;
  input.maxLength = 80;
  input.placeholder = "Session title";
  cancel.type = "button";
  cancel.textContent = "Cancel";
  cancel.onclick = () => dialog.close();
  save.className = "primary";
  label.textContent = "Session title ";
  label.append(input);
  form.append(label, cancel, save);
  dialog.append(form);
  document.body.append(dialog);
  let title = "",
    action = "create";
  async function request(data: unknown) {
    try {
      const res = await json("/sessions", data);
      if (res.status === 404) return;
      if (!res.ok) throw Error();
      const result = (await res.json()) as { current: string; items: Session[] };
      const list = get("sessions");
      list.replaceChildren();
      for (const item of result.items) {
        const button = document.createElement("button");
        button.textContent = item.title;
        button.title = item.title;
        if (item.id === result.current) {
          title = item.title;
          document.title = title + " · Tolkito";
          get("sessionTitle").textContent = title + " ✎";
          button.setAttribute("aria-current", "true");
          button.onclick = () => edit("rename");
        } else button.onclick = () => void request({ action: "open", id: item.id });
        list.append(button);
      }
      get("sessionNav").hidden = false;
      get("sessionTitle").hidden = false;
      get("sessionError").textContent = "";
    } catch {
      get("sessionError").textContent = "Could not open session. Try again.";
    }
  }
  function edit(mode: string) {
    action = mode;
    input.value = mode === "rename" ? title : "";
    save.textContent = mode === "rename" ? "Rename" : "Create";
    dialog.showModal();
    input.select();
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    if (input.value.trim()) {
      dialog.close();
      void request({ action, title: input.value.trim() });
    }
  };
  get("newSession").onclick = () => edit("create");
  get("sessionTitle").onclick = () => edit("rename");
  const refresh = () => void request({ action: "list" });
  window.addEventListener("focus", refresh);
  return refresh;
}

export function files() {
  const folder = get("files");
  const dialog = document.createElement("dialog"),
    name = document.createElement("h2"),
    preview = document.createElement("div"),
    close = document.createElement("button"),
    download = document.createElement("button");
  dialog.className = "file-preview";
  close.textContent = "Close";
  close.onclick = () => dialog.close();
  download.textContent = "Download .md";
  dialog.append(name, download, close, preview);
  document.body.append(dialog);
  const entries = new Map<HTMLElement, HTMLButtonElement>();
  let current: HTMLElement | undefined;
  dialog.onclose = () => {
    current = undefined;
    download.onclick = null;
    preview.replaceChildren();
  };
  return {
    reset() {
      current = undefined;
      download.onclick = null;
      preview.replaceChildren();
      entries.clear();
      folder.replaceChildren();
      dialog.close();
    },
    show(line: HTMLElement, role: string, source: () => string, writing: boolean) {
      let button = entries.get(line);
      if (!button) {
        button = document.createElement("button");
        const filename = role.toLowerCase() + "-" + (entries.size + 1) + ".md";
        button.title = filename;
        button.onclick = () => {
          current = line;
          name.textContent = filename;
          preview.replaceChildren(line.cloneNode(true));
          download.onclick = () => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([source()], { type: "text/markdown" }));
            link.download = filename;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 5000);
          };
          dialog.showModal();
        };
        entries.set(line, button);
        folder.prepend(button);
      }
      button.textContent = (writing ? "● " : "▤ ") + button.title;
      button.dataset.writing = String(writing);
      if (current === line) preview.replaceChildren(line.cloneNode(true));
    },
  };
}
