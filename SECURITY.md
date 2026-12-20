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

- A review session publishes a link through the selected connection mode:
  OpenTunnel (the default), Local, or Custom. Anyone who has a site's link can
  read that session's site items, screenshots and captured errors until the
  session ends. Treat the link like a password.
- OpenTunnel is a blind TLS relay (https://opentunnel.xyz): the bridge keeps the
  P-256 private key and terminates TLS locally, so the relay cannot read HTTP
  plaintext or the Fastmark site secret. It still sees connection metadata
  (route hostname, visitor IP, timing, volume) and can deny service; the hosted
  service has no SLA. The persistent tunnel hostname appears in certificate
  transparency logs; per-session route names do not. A route name is not
  authentication: the per-site secret, `Origin` header rejection and readiness
  probe remain the security boundary, and the bridge never treats a loopback
  peer as local/trusted.
- The OpenTunnel identity files under `<data dir>/opentunnel/fastmark/` (token,
  P-256 private key, certificate, chain, `tunnel.json`, plus `pending.json`
  while provisioning) are locally generated credentials. Keep them in the user
  data directory and do not copy or share them. `fastmark uninstall` removes the
  data directory including this identity.
- The **Local** connection mode skips the tunnel for sites whose screenshots
  must not leave the machine.
- Screenshot redaction pixelates password fields in the page, open shadow roots
  and same-origin iframes. Cross-origin iframe contents cannot be inspected
  from the extension, so they are not redacted; avoid marking over embedded
  cross-origin forms.
- Release files are listed in `SHA256SUMS`, which is signed with the release SSH
  key; the install scripts verify it and download only the `fastmark` binary.
