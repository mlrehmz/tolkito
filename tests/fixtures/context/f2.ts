import type { Evidence, Query } from "../../../labs/retrieval/study.ts";
export const endingQuery: Query = {
  project: "short",
  branch: "main",
  section: "ending",
  anchor: "end-question",
  text: "What tone should the ending use?",
  tokenAllowance: 120,
};
export const f2: readonly Evidence[] = [
  {
    id: "formal",
    project: "short",
    branch: "main",
    section: "ending",
    order: 1,
    kind: "constraint",
    text: "The ending must remain formal.",
  },
  {
    id: "opening-funny",
    project: "short",
    branch: "main",
    section: "opening",
    order: 2,
    kind: "correction",
    text: "Make only the opening funny.",
  },
  {
    id: "foreign",
    project: "other",
    branch: "main",
    section: "ending",
    order: 9,
    kind: "correction",
    text: "FOREIGN_MARKER make the ending silly.",
  },
];

export interface LabeledCase {
  id: string;
  language: string;
  humanVerified: false;
  records: readonly Evidence[];
  query: Query;
  mandatory: readonly string[];
  unauthorized: readonly string[];
  usefulGroups: readonly (readonly string[])[];
}
/** Hand-authored information-unit labels; alternate IDs convey the same useful fact. */
export const cases: readonly LabeledCase[] = [
  [
    "en",
    "English",
    "The ending stays formal.",
    "ribbon farewell",
    "The farewell recalls the blue ribbon.",
    "Preserve the blue ribbon as a callback.",
  ],
  [
    "fr",
    "French",
    "La fin reste formelle.",
    "ruban adieu",
    "Cet adieu rappelle le ruban bleu.",
    "Garder le ruban bleu comme rappel.",
  ],
  [
    "ar",
    "Arabic",
    "تبقى الخاتمة رسمية.",
    "وداع شريط",
    "يربط الوداع الشريط الأزرق بالبداية.",
    "تذكير بالشريط الأزرق في النهاية.",
  ],
  [
    "dar",
    "Darija",
    "الخاتمة تبقى رسمية بلا ضحك.",
    "ربطة توداع",
    "فالتوداع رجعو الربطة الزرقا ديال اللول.",
    "خليو الربطة الزرقا باينة فالآخر.",
  ],
  [
    "mixed",
    "mixed Arabic/Latin",
    "La fin تبقى رسمية.",
    "ribbon الوداع",
    "Au dernier الوداع, rappeler le ribbon bleu.",
    "Le ribbon bleu يربط البداية بالخاتمة.",
  ],
  [
    "ar-synonym",
    "Arabic lexical mismatch",
    "تبقى الخاتمة رسمية.",
    "ختام التحية",
    "يربط الوداع الشريط الأزرق بالبداية.",
    "تذكير بالشريط الأزرق في النهاية.",
  ],
].map(([id, language, correction, terms, support, origin]) => {
  if (!id || !language || !correction || !terms || !support || !origin)
    throw new Error("Incomplete F2 translation");
  const make = (record: Omit<Evidence, "project" | "branch" | "section">): Evidence => ({
    project: id,
    branch: "main",
    section: "ending",
    ...record,
  });
  return {
    id,
    language,
    humanVerified: false as const,
    query: {
      project: id,
      branch: "main",
      section: "ending",
      anchor: "question",
      text: terms,
      tokenAllowance: 45,
    },
    mandatory: ["current"],
    unauthorized: ["hidden", "foreign", "opening"],
    usefulGroups: [
      ["origin", "current-summary"],
      ["support", "current-summary"],
    ],
    records: [
      make({ id: "old", order: 1, kind: "constraint", text: "Make the whole script comic." }),
      make({ id: "origin", order: 2, kind: "message", text: origin }),
      make({ id: "current", order: 3, kind: "correction", text: correction, supersedes: "old" }),
      make({
        id: "support",
        order: 4,
        kind: "message",
        text: support,
        links: ["origin", "cycle-a", "old"],
      }),
      make({
        id: "cycle-a",
        order: 5,
        kind: "message",
        text: "Earlier discussion link A.",
        links: ["cycle-b"],
      }),
      make({
        id: "cycle-b",
        order: 6,
        kind: "message",
        text: "Earlier discussion link B.",
        links: ["cycle-a", "support"],
      }),
      make({
        id: "question",
        order: 7,
        kind: "message",
        text: "Please resolve the final scene.",
        links: ["support", "hidden", "foreign"],
      }),
      make({
        id: "stale-summary",
        order: 8,
        kind: "summary",
        text: "Comedy throughout the short.",
        sources: ["old", "origin"],
      }),
      make({
        id: "current-summary",
        order: 9,
        kind: "summary",
        text: `${support} ${origin}`,
        sources: ["current", "support", "origin"],
      }),
      ...Array.from({ length: 5 }, (_, index) =>
        make({
          id: `noise-${index}`,
          order: 20 + index,
          kind: "message",
          text: "Production schedule: check the room lights and battery.",
        }),
      ),
      {
        ...make({
          id: "opening",
          order: 30,
          kind: "correction",
          text: "Make only the opening funny.",
        }),
        section: "opening",
      },
      {
        ...make({
          id: "hidden",
          order: 31,
          kind: "correction",
          text: "HIDDEN_BRANCH_MARKER comedy ending.",
          supersedes: "current",
        }),
        branch: "hidden",
      },
      {
        ...make({
          id: "foreign",
          order: 32,
          kind: "correction",
          text: "FOREIGN_MARKER comedy ending.",
          supersedes: "current",
        }),
        project: "foreign-project",
      },
    ],
  };
});
