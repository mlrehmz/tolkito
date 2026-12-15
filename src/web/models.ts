import type { InferenceView } from "../inference/runtime.js";

/** A catalog is an explicit network action. Opening settings reads local status only. */
export function bindModels(
  json: (path: string, data?: unknown) => Promise<Response>,
  changed: () => void,
) {
  function node<T extends HTMLElement = HTMLElement>(id: string) {
    const result = document.getElementById(id);
    if (!result) throw Error("Missing model control");
    return result as T;
  }
  const dialog = node<HTMLDivElement>("models"),
    trigger = node<HTMLButtonElement>("chooseModel"),
    vendor = node<HTMLSelectElement>("vendor"),
    model = node<HTMLSelectElement>("model"),
    refresh = node<HTMLButtonElement>("refreshModels"),
    apply = node<HTMLButtonElement>("applyModel"),
    notice = node("modelNotice"),
    usage = node<HTMLFormElement>("usage"),
    tokens = node<HTMLInputElement>("tokens");
  let state: InferenceView | undefined,
    busy = false,
    statusMessage = "";
  const current = () => state?.providers.find((p) => p.id === vendor.value);
  function describe() {
    const provider = current(),
      item = provider?.models.find((m) => m.id === model.value);
    notice.textContent = statusMessage || (!provider?.configured ? (provider?.reason ?? "") : "");
    const hosted = vendor.value === "cloudflare" || vendor.value === "groq";
    node("modelLabel").hidden = vendor.value === "manual";
    node("modelInfo").textContent = [
      provider?.reason,
      item?.capabilities.join(" · "),
      item?.reason,
      vendor.value === "manual" ? "Save notes locally without asking an agent." : "",
    ]
      .filter(Boolean)
      .join(" ");
    refresh.hidden = !hosted;
    refresh.disabled = busy || !provider?.configured;
    apply.disabled =
      busy || !provider?.configured || (vendor.value !== "manual" && !item?.available);
    node("modelCost").textContent =
      hosted && state
        ? `${state.runtime.approval === "automatic" ? "Requests are sent automatically to the selected provider." : state.runtime.approval === "browser" ? "Review each outgoing request in the app." : "Approve each transfer in your terminal."} ${state.runtime.used} of ${state.runtime.requestLimit} requests used in this workspace. Confirmed total: ${state.runtime.confirmedTokens.toLocaleString()} tokens${state.runtime.unknownRequests ? ` · ${state.runtime.unknownRequests} request with unknown usage` : ""}. Provider totals include prompt and output. Check your provider for account-wide usage and costs.`
        : "";
  }
  function list() {
    model.replaceChildren(
      ...(current()?.models ?? []).map(
        (item) => new Option(item.name + (item.available ? "" : " · unavailable"), item.id),
      ),
    );
    if (
      state?.active.provider === vendor.value &&
      current()?.models.some((m) => m.id === state?.active.model)
    )
      model.value = state.active.model;
    describe();
  }
  async function request(action: string, extra: Record<string, unknown> = {}) {
    if (busy) return;
    busy = true;
    statusMessage = action === "refresh" ? "Checking account catalog…" : "Loading…";
    vendor.disabled = model.disabled = true;
    describe();
    try {
      const res = await json("/inference", { action, ...extra });
      if (res.status === 404) {
        trigger.hidden = true;
        return;
      }
      if (!res.ok) throw Error();
      const view = (await res.json()) as InferenceView;
      if (view.kind !== "inference") throw Error();
      state = view;
      const active = view.providers.find((p) => p.id === view.active.provider);
      const label = view.active.model
        ? `${active?.name} · ${view.active.model}`
        : "Choose a provider & model";
      trigger.hidden = false;
      trigger.textContent = label + " ⌄";
      trigger.title = label;
      node("activeModel").textContent = "Active · " + (view.active.model ? label : "Notes only");
      const previous = vendor.value;
      vendor.replaceChildren(
        ...view.providers.map(
          (p) => new Option(p.name + (p.configured ? "" : " · setup required"), p.id),
        ),
      );
      vendor.value = action === "status" || !previous ? view.active.provider : previous;
      list();
      statusMessage = view.error ?? "";
      usage.hidden = !view.runtime.pending;
      tokens.value = "";
      if (action === "select" && !view.error) {
        dialog.hidePopover();
        changed();
      }
    } catch {
      statusMessage =
        "Unable to confirm your selection. Reopen settings to check the active writer.";
      trigger.hidden = false;
    } finally {
      busy = false;
      vendor.disabled = model.disabled = false;
      describe();
    }
  }
  trigger.onclick = () => {
    const bounds = trigger.getBoundingClientRect();
    dialog.style.left = `${Math.max(12, Math.min(innerWidth - 352, bounds.right - 340))}px`;
    dialog.style.bottom = `${innerHeight - bounds.top + 8}px`;
    dialog.showPopover();
    void request("status");
  };
  node("dismissModels").onclick = () => dialog.hidePopover();
  vendor.onchange = () => {
    statusMessage = "";
    list();
  };
  model.onchange = () => {
    statusMessage = "";
    describe();
  };
  refresh.onclick = () => void request("refresh", { provider: vendor.value });
  apply.onclick = () => void request("select", { provider: vendor.value, model: model.value });
  usage.onsubmit = (event) => {
    event.preventDefault();
    if (state?.runtime.pending)
      void request("resolve", {
        attempt: state.runtime.pending.attempt,
        tokens: tokens.valueAsNumber,
        confirm: true,
      });
  };
  return () => void request("status");
}
