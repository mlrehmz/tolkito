import { type Role, roles } from "./index.ts";

/** Explicit assignment takes priority over text. A reply targets its author by default. */
export function address(text: string, assigned?: Role[], author?: Role) {
  if (assigned) return { recipients: [...new Set(assigned)], trigger: "assignment" };
  if (author) return { recipients: [author], trigger: "reply" };
  const mentions = new Set<Role>();
  for (const token of text.matchAll(/(?<![\p{L}\p{N}_@+-])@([\p{L}\p{N}_-]*)/gu)) {
    const role = roles.find((name) => name.toLowerCase() === token[1]?.toLowerCase());
    if (!role) return null;
    mentions.add(role);
  }
  return mentions.size
    ? { recipients: [...mentions], trigger: "mention" }
    : { recipients: ["Writer" as const], trigger: "default" };
}
