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
// UniBird updates itself from its GitHub releases: the one finding that says so is expected, for
// exactly the update address in the manifest. Every other finding fails as before.
const { update_url: updates } = JSON.parse(readFileSync("addon/manifest.json", "utf8")).browser_specific_settings.gecko;
const expected = finding => finding.ruleId === "update-url" && finding.file === "manifest.json" && finding.item === updates;
let report;
try {
  report = JSON.parse(lint.stdout);
} catch (_) {
  process.stderr.write(lint.stdout || "Linter returned no report.\n");
  process.exit(1);
}
console.log("Thunderbird lint:", JSON.stringify(report.summary));
for (const finding of report.findings) console.log(expected(finding) ? "Expected:" : "", JSON.stringify(finding));
const others = report.findings.filter(finding => !expected(finding));
const announced = report.findings.length - others.length;
if (announced !== 1) {
  console.error(`Expected exactly one update-url finding for ${updates}, found ${announced}.`);
  process.exit(1);
}
// The linter's exit status counts the expected finding too; with no other finding, it passes.
process.exit(others.length || (lint.status !== 0 && lint.status !== 1) ? 1 : 0);
