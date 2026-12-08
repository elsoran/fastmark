# Protocol fixtures

One JSON file per extension ⇄ bridge message (ARCHITECTURE.md: Protocol), split by direction. Both sides run contract tests against them:

- Go: `bridge/internal/host/contract_test.go` decodes every fixture strictly (unknown fields fail) into the bridge's types.
- TypeScript: `extension/test/contract.test.ts` checks every fixture's fields against the extension's types.

Change a message: update the fixture first, then both sides until their tests pass.
