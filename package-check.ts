import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** No deliverable application exists yet. Keep all lab and local state out of packages. */
const packages: { files: { path: string }[] }[] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
assert.deepEqual(
  packages.map((pkg) => pkg.files.map((file) => file.path).sort()),
  [["README.md", "package.json"]],
);
console.log("Package contains only the overview and manifest.");
