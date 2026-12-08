# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's
[private vulnerability reporting](https://github.com/elsoran/fastmark/security/advisories/new)
rather than in a public issue. Include the version (`fastmark version`), your
operating system and browser, and steps to reproduce.

This is a small volunteer project, so there is no bug bounty and no fixed
response time, but reports are read and fixes are released as soon as practical.

## Supported versions

Only the latest release gets security fixes.

## Scope notes

- A review session publishes a temporary link through a Cloudflare quick tunnel.
  Anyone who has the link can read that session's items, screenshots and
  captured errors until the session ends. Treat the link like a password.
- The "Local only" setting skips the tunnel for sites whose screenshots must not
  leave the machine.
- Release files are listed in `SHA256SUMS`, which is signed with the release SSH
  key; the install scripts verify it.
