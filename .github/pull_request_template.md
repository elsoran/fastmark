### What changed

<!-- One logical change. Link the issue it closes, if any. -->

### Why

### How it was verified

<!-- Paste the checks you ran. AGENTS.md lists the full local set. -->

- [ ] Bridge: `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --all-targets`
- [ ] Extension: `npm run lint && npm run typecheck && npm test`
- [ ] E2E (`npx playwright test`) when the extension or bridge behaviour changed
- [ ] `ARCHITECTURE.md` updated when behaviour changed

### Notes for reviewers
