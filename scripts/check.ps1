# One-command local verification: the checks AGENTS.md lists, minus release builds.
# Run after `npm ci` in extension\ and plugins\opencode\.
$ErrorActionPreference = "Stop"
$Repo = Split-Path -Parent $PSScriptRoot

function Invoke-Step {
  param([string]$Where, [scriptblock]$What)
  Write-Host "`n== $Where ==" -ForegroundColor Cyan
  Push-Location $Where
  try {
    & $What
    if ($LASTEXITCODE -ne 0) { throw "failed in $Where" }
  } finally {
    Pop-Location
  }
}

Invoke-Step (Join-Path $Repo "bridge") {
  cargo fmt --check
  if ($LASTEXITCODE -ne 0) { return }
  cargo clippy --all-targets -- -D warnings
  if ($LASTEXITCODE -ne 0) { return }
  cargo test --all-targets
}

Invoke-Step (Join-Path $Repo "extension") {
  npm run lint
  if ($LASTEXITCODE -ne 0) { return }
  npm run typecheck
  if ($LASTEXITCODE -ne 0) { return }
  npm test
}

Invoke-Step (Join-Path $Repo "plugins\opencode") {
  npm run typecheck
  if ($LASTEXITCODE -ne 0) { return }
  npm test
}

Invoke-Step $Repo { node scripts/check-docs.mjs }

Write-Host "`nall checks passed" -ForegroundColor Green
