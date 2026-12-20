#!/usr/bin/env node
// npm audit for one workspace, failing only on packages outside its allowlist.
// The allowlist (JSON: {reason, packages}) is for advisories in a dependency's
// own tree that this repo cannot fix; everything else still fails the check.
// Usage: node scripts/audit.mjs <dir> [allowlist.json]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [dir, allowFile] = process.argv.slice(2);
if (!dir) {
  console.error("usage: node scripts/audit.mjs <dir> [allowlist.json]");
  process.exit(2);
}
const where = path.resolve(root, dir);

let report;
try {
  const args = ["audit", "--json", "--package-lock-only"];
  const [cmd, cmdArgs] =
    process.platform === "win32" ? ["cmd", ["/d", "/s", "/c", "npm", ...args]] : ["npm", args];
  report = JSON.parse(execFileSync(cmd, cmdArgs, { cwd: where, encoding: "utf8" }));
} catch (e) {
  report = JSON.parse(e.stdout); // npm audit exits non-zero when vulnerabilities exist
}

let allowed = new Set();
let reason = "";
if (allowFile && fs.existsSync(path.resolve(root, allowFile))) {
  const allow = JSON.parse(fs.readFileSync(path.resolve(root, allowFile), "utf8"));
  allowed = new Set(allow.packages ?? []);
  reason = allow.reason ?? "";
}

const vulnerabilities = Object.values(report.vulnerabilities ?? {});
let failed = 0;
let muted = 0;
for (const vuln of vulnerabilities) {
  const advisories = (vuln.via ?? []).filter((v) => typeof v === "object" && v.url);
  if (advisories.length === 0) continue;
  if (allowed.has(vuln.name)) {
    muted += advisories.length;
    continue;
  }
  for (const a of advisories) {
    failed += 1;
    console.error(`${dir}: ${vuln.name}: ${a.severity}: ${a.title} (${a.url})`);
  }
}

const present = new Set(vulnerabilities.map((v) => v.name));
const stale = [...allowed].filter((p) => !present.has(p));
if (stale.length) console.log(`${dir}: allowlist entries no longer needed: ${stale.join(", ")}`);

if (failed) process.exit(1);
console.log(`${dir}: audit ok${muted ? ` (${muted} allowlisted advisor${muted === 1 ? "y" : "ies"}${reason ? `: ${reason}` : ""})` : ""}`);
