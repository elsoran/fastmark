#!/usr/bin/env node
// Checks the docs against the code they describe:
// - relative Markdown links resolve
// - `fastmark <command>` (in backticks or a code block) is a real CLI subcommand
// - `npm run <script>` names a script that exists in one of the workspaces
// Run with `node scripts/check-docs.mjs`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DOCS = [
  "README.md",
  "ARCHITECTURE.md",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "PRIVACY.md",
  "CHANGELOG.md",
  "protocol/README.md",
  "plugins/opencode/README.md",
];

// Subcommands handled in bridge/src/cli.rs main_async.
const CLI = new Set(["status", "quit", "doctor", "install", "uninstall", "update", "version", "help"]);

const SCRIPTS = new Set();
for (const pkg of ["extension/package.json", "e2e/package.json", "plugins/opencode/package.json"]) {
  for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(root, pkg), "utf8")).scripts ?? {})) {
    SCRIPTS.add(name);
  }
}

const problems = [];
const check = (rel, re, fn) => {
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  for (const m of text.matchAll(re)) fn(m);
};

for (const rel of DOCS) {
  check(rel, /\]\(([^)\s]+)\)/g, ([, target]) => {
    if (/^(https?:|mailto:|#)/.test(target)) return;
    const clean = target.split("#")[0];
    if (!clean) return;
    if (!fs.existsSync(path.resolve(root, path.dirname(rel), clean))) {
      problems.push(`${rel}: link target not found: ${target}`);
    }
  });
  check(rel, /`fastmark ([a-z][a-z-]*)/g, ([, cmd]) => {
    if (!CLI.has(cmd)) problems.push(`${rel}: unknown CLI command "fastmark ${cmd}"`);
  });
  check(rel, /^\s*(?:\$ )?fastmark ([a-z][a-z-]*)/gm, ([, cmd]) => {
    if (!CLI.has(cmd)) problems.push(`${rel}: unknown CLI command "fastmark ${cmd}"`);
  });
  check(rel, /npm run ([a-z0-9:-]+)/g, ([, script]) => {
    if (!SCRIPTS.has(script)) problems.push(`${rel}: unknown npm script "${script}"`);
  });
}

if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`docs ok (${DOCS.length} files, ${CLI.size} CLI commands, ${SCRIPTS.size} npm scripts)`);
