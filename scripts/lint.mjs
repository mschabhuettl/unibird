// SPDX-License-Identifier: MPL-2.0
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
function walk(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const name = `${path}/${entry.name}`;
    if (entry.isDirectory()) walk(name);
    else if (name.endsWith(".js")) {
      const result = spawnSync(process.execPath, ["--check", name], { stdio: "inherit" });
      if (result.status) process.exit(result.status);
    } else if (name.endsWith(".json")) JSON.parse(readFileSync(name, "utf8"));
  }
}
walk("addon");
console.log("JavaScript syntax and JSON: OK");
const build = spawnSync("python3", ["scripts/build.py"], { encoding: "utf8" });
if (build.status) {
  process.stderr.write(build.stderr);
  process.exit(build.status);
}
// The package just built, of the version in the manifest.
const { version } = JSON.parse(readFileSync("addon/manifest.json", "utf8"));
const lint = spawnSync(process.execPath, ["node_modules/@thunderbirdops/webext-linter/verify.js",
  `dist/unibird-${version}.xpi`, "--allow-experiments", "--eslint", "--cdn-lib-lookup", "false",
  "--warnings-as-errors", "--report-format", "json"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
if (lint.stderr) process.stderr.write(lint.stderr);
try {
  const report = JSON.parse(lint.stdout);
  console.log("Thunderbird lint:", JSON.stringify(report.summary));
  for (const finding of report.findings) console.log(JSON.stringify(finding));
} catch (_) {
  process.stderr.write(lint.stdout || "Linter returned no report.\n");
  process.exit(1);
}
process.exit(lint.status ?? 1);
