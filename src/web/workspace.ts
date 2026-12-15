import type { FeedEvent, Role } from "../studio/contracts.js";
import { agents, mentionedRoles } from "./mentions.js";

/** Intent navigation only. Task modules and the service retain every command boundary. */
export function workspaceControls(
  resetMentions: () => void,
  carryToShared: () => boolean,
  replyRole: () => Role | undefined,
  recentRole: () => Role | undefined,
) {
  function node<T extends HTMLElement = HTMLElement>(id: string) {
    const found = document.getElementById(id);
    if (!found) throw Error(`Missing workspace element: ${id}`);
    return found as T;
  }
  const input = node<HTMLTextAreaElement>("direction"),
    picker = node<HTMLSelectElement>("conversation");
  const modes = node<HTMLSelectElement>("mode"),
    context = ["direction", "memory", "evolution"];
  const feed = node("feed"),
    room = node("room");
  function sizeComposer() {
    input.style.height = "48px";
    const contentHeight = input.scrollHeight;
    input.style.height = `${Math.min(160, Math.max(48, contentHeight))}px`;
    input.style.overflowY = contentHeight > 160 ? "auto" : "hidden";
  }
  function syncHistory() {
    room.classList.toggle("has-history", !!feed.querySelector("article"));
  }
  new MutationObserver(() => {
    syncHistory();
    sizeComposer();
  }).observe(feed, { childList: true });
  window.addEventListener("resize", sizeComposer);
  syncHistory();
  let origin: HTMLElement | undefined;
  let restoreTeam: (() => void) | undefined;
  function revealContextHost() {
    const focused = document.querySelector<HTMLButtonElement>(
      '#roomFocus[aria-pressed="true"], #draftFocus[aria-pressed="true"]',
    );
    focused?.click();
    if (!node("project").hidden) {
      if (focused) restoreTeam = () => focused.click();
      return;
    }
    const visibility = node<HTMLInputElement>("projectView");
    const wasEnabled = visibility.checked;
    if (!wasEnabled) visibility.click();
    const compact = innerWidth < 900;
    if (node("project").hidden) node("toggleProject").click();
    restoreTeam = () => {
      if (compact && !node("project").hidden) node("toggleProject").click();
      if (!wasEnabled && visibility.checked) visibility.click();
      focused?.click();
    };
  }
  function recoverFocus() {
    if (origin?.getClientRects().length) origin.focus();
    else input.focus();
  }
  function closeContexts() {
    for (const name of context) {
      node(`${name}Body`).hidden = true;
      node(`${name}Toggle`).setAttribute("aria-expanded", "false");
    }
    restoreTeam?.();
    restoreTeam = undefined;
  }
  function openBrief(event: Event) {
    revealContextHost();
    if (node("directionBody").hidden) node("directionToggle").click();
    origin = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    node("briefIntent").focus();
  }
  function recipient() {
    const role = replyRole();
    input.placeholder =
      modes.value === "post"
        ? "Save a note…"
        : role
          ? `Reply to ${role}…`
          : `Message ${mentionedRoles(input.value).join(", ") || picker.value || recentRole() || "Writer"}…`;
    sizeComposer();
    const explicit = mentionedRoles(input.value);
    node("recipientLabel").textContent =
      modes.value === "post"
        ? "Local note · no agent reply"
        : role
          ? `Replying to ${role}`
          : `To ${explicit.join(", ") || picker.value || recentRole() || "Writer"}`;
    for (const button of node("agents").querySelectorAll<HTMLButtonElement>("[data-agent]"))
      button.setAttribute(
        "aria-pressed",
        String(
          explicit.some((name) => name?.toLowerCase() === button.dataset.agent?.toLowerCase()),
        ),
      );
  }
  for (const agent of agents) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-button";
    button.dataset.agent = agent.name;
    button.setAttribute("aria-label", `Ask ${agent.name}`);
    const initial = document.createElement("span"),
      body = document.createElement("span"),
      name = document.createElement("strong"),
      role = document.createElement("small");
    initial.className = "agent-initial";
    initial.textContent = agent.name[0] ?? "";
    name.textContent = agent.name;
    role.textContent =
      (
        {
          Writer: "Develop the story",
          Critic: "Question what works",
          Interviewer: "Clarify your intent",
          Director: "Guide the collaboration",
          Editor: "Refine the draft",
        } as Record<string, string>
      )[agent.name] ?? agent.description;
    body.append(name, role);
    button.append(initial, body);
    button.onclick = () => {
      if (picker.value && !carryToShared()) return;
      if (!node<HTMLButtonElement>("reply").hidden) node("reply").click();
      modes.value = "send";
      modes.dispatchEvent(new Event("change"));
      const prefix = input.value && !/\s$/.test(input.value) ? " " : "";
      if (!mentionedRoles(input.value).includes(agent.name))
        input.value += `${prefix}@${agent.name} `;
      resetMentions();
      recipient();
      input.focus();
    };
    node("agents").append(button);
    const description = document.createElement("section"),
      h = document.createElement("h3"),
      text = document.createElement("p");
    h.textContent = agent.name;
    text.textContent = agent.description;
    description.append(h, text);
    node("agentDescriptions").append(description);
  }
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    for (const menu of document.querySelectorAll<HTMLDetailsElement>(".panel-menu[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  for (const name of context) {
    document.addEventListener("click", (event) => {
      if (
        !(event.target instanceof Element) ||
        event.target.closest("button") !== node(`${name}Toggle`)
      )
        return;
      const opening = !node(`${name}Body`).hidden;
      for (const other of context)
        if (other !== name) {
          node(`${other}Body`).hidden = true;
          node(`${other}Toggle`).setAttribute("aria-expanded", "false");
        }
      if (opening) {
        revealContextHost();
        origin = node(`${name}Toggle`);
        node(`${name}Body`).focus({ preventScroll: true });
      } else if (restoreTeam) {
        restoreTeam();
        restoreTeam = undefined;
        recoverFocus();
      }
    });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-close-context]"))
    button.onclick = () => {
      closeContexts();
      recoverFocus();
    };
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open], :popover-open")) return;
      if (document.activeElement === input && input.getAttribute("aria-expanded") === "true")
        return;
      const menu = document.querySelector<HTMLDetailsElement>(
        ".panel-menu[open], #messageOptions[open]",
      );
      if (menu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        menu.open = false;
        menu.querySelector("summary")?.focus();
        return;
      }
      if (context.some((name) => !node(`${name}Body`).hidden)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeContexts();
        recoverFocus();
      }
    },
    true,
  );
  node("startBrief").onclick =
    node("scriptStartBrief").onclick =
    node("reviewDecision").onclick =
      openBrief;
  node("starter").onclick = () => {
    input.value = "A child loses a kite. It comes back with a note. Help me develop the idea.";
    resetMentions();
    recipient();
    input.focus();
  };
  node("pickAgent").onclick = () => {
    input.value += input.value && !/\s$/.test(input.value) ? " @" : "@";
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const info = node<HTMLDialogElement>("agentInfo");
  node("meetTeam").onclick = () => info.showModal();
  node("closeAgentInfo").onclick = () => info.close();
  input.addEventListener("input", recipient);
  picker.addEventListener("change", () => {
    resetMentions();
    recipient();
  });
  modes.addEventListener("change", recipient);
  recipient();
  return {
    openBrief,
    recipient,
    enableNavigation() {
      for (const button of document.querySelectorAll<HTMLButtonElement>(
        "[data-close-context], [data-resize-context]",
      ))
        button.disabled = false;
    },
    observe(event: FeedEvent) {
      sizeComposer();
      if (event.direction) {
        const pending = event.direction.pending;
        node("decisionAlert").hidden = !pending;
        node("decisionSummary").textContent = pending?.label ?? "";
      }
    },
    reset() {
      node("decisionAlert").hidden = true;
      recipient();
    },
    revoke() {
      closeContexts();
      info.close();
    },
  };
}
