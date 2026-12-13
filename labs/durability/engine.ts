/** The provider callback is the only simulated external boundary. */
export type Provider = (task: string, attempt: number) => Promise<void>;
export type Engine = { dispatch: Provider; close: () => Promise<void> };
export type OpenEngine = (path: string, provider: Provider) => Promise<Engine>;

export const openEngine: OpenEngine = async (path, provider) => {
  const name = process.env.TOLKITO_ENGINE ?? "core";
  if (name === "core") return { dispatch: provider, close: async () => {} };
  if (name !== "pi" && name !== "graph") throw Error("Unknown comparison engine");
  const adapter: { open: OpenEngine } = await import(`./comparison/${name}.ts`);
  return adapter.open(path, provider);
};
