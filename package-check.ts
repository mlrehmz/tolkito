import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** Keep local builds, lab files and private state out of the package. */
const packages: { files: { path: string }[] }[] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
assert.deepEqual(
  packages.map((pkg) => pkg.files.map((file) => file.path).sort()),
  [["LICENSE", "README.md", "package.json"]],
);
console.log("Package contains only the license, overview and manifest.");
