# Contributing

Thanks for your interest in Fastmark. It's a small project maintained in
spare time, so replies to issues and pull requests may take a while, and not
every feature request will be taken on.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on
  the approach before you spend time on it.
- [ARCHITECTURE.md](ARCHITECTURE.md) describes how Fastmark works and why. A
  change in behaviour should update it.
- Report security problems privately; see [SECURITY.md](SECURITY.md).

## Development

See the Development section of the [README](README.md#development) and
[AGENTS.md](AGENTS.md), which lists the checks CI runs. Please run them before
opening a pull request.

## Pull requests

- Keep each pull request to one change, with tests where they make sense.
- Write commit messages in the imperative ("Add …", "Fix …").
- Commits must be authored by a human, with no bot/agent attribution trailers.
  Apply dependency updates as human commits rather than merging bot PRs.
  Run `git config core.hooksPath .githooks` once after cloning to enable the
  local commit check.
- By contributing, you agree that your contribution is licensed under the
  [MIT License](LICENSE).

## Support

If Fastmark saves you time, you can support its development on
[Ko-fi](https://ko-fi.com/elsoran).
