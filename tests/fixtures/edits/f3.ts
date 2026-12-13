import type { Lines } from "../../../src/scripts/types.ts";

/** Synthetic F3 variants: Writer changes the hook; Editor changes only body pacing. */
export const f3 = {
  base: {
    hook: "Imagine une minute sans écran.",
    body: "On court. On oublie de respirer.",
    ending: "جرّب دابا.",
  } satisfies Lines,
  writer: {
    author: "Writer",
    text: "Et si ton téléphone faisait une pause ?",
    source: "writer-completed-message",
  },
  human: "Aujourd’hui, je reprends ma minute.",
  editor: {
    author: "Editor",
    text: "On court.\nUne pause.\nOn respire.",
    source: "editor-completed-message",
  },
};
