import { spawnSync } from "node:child_process";
import { copyFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const projectRoot = dirname(fileURLToPath(import.meta.url));
const outputDirectory = resolve(projectRoot, "dist");

await rm(outputDirectory, { force: true, recursive: true });

const compiler = spawnSync(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"],
  { cwd: projectRoot, stdio: "inherit" },
);

if (compiler.error) {
  console.error(`Could not start TypeScript compiler: ${compiler.error.message}`);
  process.exitCode = 1;
} else {
  process.exitCode = compiler.status ?? 1;
}

if (process.exitCode === 0) {
  await build({
    entryPoints: ["src/web/room.ts", "src/web/mentions.ts"],
    bundle: true,
    format: "esm",
    target: "es2023",
    outdir: resolve(outputDirectory, "web"),
  });
  for (const file of ["index.html", "room.css", "tokens.css", "workspace.css", "panels.css"])
    await copyFile(resolve(projectRoot, "src/web", file), resolve(outputDirectory, "web", file));
}
