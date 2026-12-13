import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { deserialize, serialize } from "node:v8";
import { Annotation, END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { OpenEngine } from "../engine.ts";

/** Small lab-only snapshot wrapper around the native checkpoint serializer/store. */
class FileSaver extends MemorySaver {
  private path: string;

  constructor(path: string) {
    super();
    this.path = path;
    if (existsSync(path)) {
      const saved = deserialize(readFileSync(path));
      if (saved.version !== 1 || !saved.storage || !saved.writes) {
        throw new Error("Invalid LangGraph scratch history");
      }
      this.storage = saved.storage;
      this.writes = saved.writes;
    }
  }

  private persist() {
    const temporary = `${this.path}.tmp`;
    const fd = openSync(temporary, "w", 0o600);
    try {
      writeFileSync(fd, serialize({ version: 1, storage: this.storage, writes: this.writes }));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, this.path);
    const directory = openSync(dirname(this.path), "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }

  override async put(...args: Parameters<MemorySaver["put"]>) {
    const result = await super.put(...args);
    this.persist();
    return result;
  }

  override async putWrites(...args: Parameters<MemorySaver["putWrites"]>) {
    await super.putWrites(...args);
    this.persist();
  }
}

/** Native checkpoints are scratch history; SQLite alone authorizes each attempt. */
export const open: OpenEngine = async (path, provider) => {
  const saver = new FileSaver(`${path}.graph`);
  const Input = Annotation.Root({ task: Annotation<string>(), attempt: Annotation<number>() });
  const graph = new StateGraph(Input)
    .addNode(
      "provider",
      async ({ task, attempt }) => {
        await provider(task, attempt);
        return {};
      },
      { retryPolicy: { maxAttempts: 1 } },
    )
    .addEdge(START, "provider")
    .addEdge("provider", END)
    .compile({ checkpointer: saver });
  return {
    dispatch: async (task, attempt) => {
      await graph.invoke(
        { task, attempt },
        {
          configurable: { thread_id: `attempt-${attempt}` },
          durability: "sync",
          // The lab driver also clears inherited tracing configuration.
          callbacks: [],
        },
      );
    },
    close: async () => {},
  };
};
