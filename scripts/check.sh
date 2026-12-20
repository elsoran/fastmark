#!/bin/sh
# One-command local verification: the checks AGENTS.md lists, minus release builds.
# Run after `npm ci` in extension/ and plugins/opencode/.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"

cd "$repo/bridge"
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets

cd "$repo/extension"
npm run lint
npm run typecheck
npm test

cd "$repo/plugins/opencode"
npm run typecheck
npm test

cd "$repo"
node scripts/check-docs.mjs
echo "all checks passed"
