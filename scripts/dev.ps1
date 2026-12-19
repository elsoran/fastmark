param(
  [switch]$Prod
)
# One-command local launcher (Windows):
#   .\scripts\dev.ps1        debug bridge + extension dev watch + open shadow root -> extension\dist-dev
#   .\scripts\dev.ps1 -Prod  release bridge + production extension build      -> extension\dist
# Both register native messaging for a throwaway Chrome profile with
# FASTMARK_TUNNEL_STUB=1, launch Chrome on the test fixture page, and restore
# your existing browser registration and environment when Chrome exits.
$ErrorActionPreference = "Stop"
$Repo = Split-Path -Parent $PSScriptRoot
$DevRoot = Join-Path $env:TEMP "fastmark-dev"
$Udd = Join-Path $DevRoot "chrome-profile"
$HomeDir = Join-Path $DevRoot "home"
$ExtId = "blcknldghciojbeecjpdpllheeghleoi"
$HostName = "dev.fastmark.bridge"
$RegPath = "HKCU\Software\Google\Chrome\NativeMessagingHosts\$HostName"
$TargetDir = if ($Prod) { "release" } else { "debug" }
$ExtDir = if ($Prod) { Join-Path $Repo "extension\dist" } else { Join-Path $Repo "extension\dist-dev" }
$Mode = if ($Prod) { "release" } else { "debug" }

New-Item -ItemType Directory -Force -Path $Udd, $HomeDir | Out-Null

Write-Host "[1/4] Building Rust bridge + tunnelstub ($Mode)..." -ForegroundColor Cyan
Push-Location (Join-Path $Repo "bridge")
try {
  if ($Prod) { cargo build --release --bins } else { cargo build --bins }
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
} finally {
  Pop-Location
}
$Bridge = Join-Path $Repo "bridge\target\$TargetDir\fastmark.exe"
$Stub = Join-Path $Repo "bridge\target\$TargetDir\tunnelstub.exe"

Write-Host "[2/4] Building extension ($Mode)..." -ForegroundColor Cyan
Push-Location (Join-Path $Repo "extension")
try {
  if ($Prod) { npm run build } else { npm run build:dev }
  if ($LASTEXITCODE -ne 0) { throw "extension build failed" }
} finally {
  Pop-Location
}

# Remember the existing native-host registration (if any) so we can put it
# back when the dev browser closes.
$PreviousManifest = $null
try {
  $query = & reg query $RegPath /ve 2>$null
  if ($LASTEXITCODE -eq 0 -and $query) {
    $match = [regex]::Match(($query -join "`n"), "REG_SZ\s+(.+)")
    if ($match.Success) {
      $candidate = $match.Groups[1].Value.Trim()
      if (Test-Path -LiteralPath $candidate) { $PreviousManifest = $candidate }
    }
  }
} catch {
  $PreviousManifest = $null
}

Write-Host "[3/4] Registering native messaging host..." -ForegroundColor Cyan
$ManifestPath = Join-Path $DevRoot "$HostName.json"
$ManifestJson = @{
  name = $HostName
  description = "Fastmark bridge (dev)"
  path = $Bridge
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($ManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))
& reg add $RegPath /ve /t REG_SZ /d $ManifestPath /f | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed to register native messaging host" }

$SavedEnv = @{}
foreach ($name in @("FASTMARK_HOME", "FASTMARK_EXTENSION_DIR", "FASTMARK_TUNNEL_STUB_BIN", "FASTMARK_TUNNEL_STUB", "FASTMARK_NO_UPDATE_CHECK")) {
  $SavedEnv[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
}

$Watch = $null
try {
  $CftChrome = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "fastmark-cft") -Filter "chrome.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
  $Chrome = @(
    $env:CHROME,
    $CftChrome,
    "C:\Program Files\Google\Chrome\Application\chrome.exe",
    "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if (-not $Chrome) { throw "Chrome for Testing not found. Run: npx @puppeteer/browsers install chrome@stable --path `$env:LOCALAPPDATA\fastmark-cft" }

  $Fixture = "file:///" + ((Join-Path $Repo "e2e\fixtures\site\index.html") -replace '\\', '/')
  if ($Prod) {
    Write-Host "[4/4] Starting Chrome with production builds (throwaway profile, stub tunnel)..." -ForegroundColor Green
  } else {
    Write-Host "[4/4] Starting extension watcher + Chrome (throwaway profile, stub tunnel)..." -ForegroundColor Green
    Write-Host "      Tip: after editing extension/src, click Reload in chrome://extensions." -ForegroundColor DarkGray
  }

  $env:FASTMARK_HOME = $HomeDir
  $env:FASTMARK_EXTENSION_DIR = $ExtDir
  $env:FASTMARK_TUNNEL_STUB_BIN = $Stub
  $env:FASTMARK_TUNNEL_STUB = "1"
  $env:FASTMARK_NO_UPDATE_CHECK = "1"

  if (-not $Prod) {
    $NpmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    $NpmExe = if ($NpmCmd) { $NpmCmd.Source } else { "npm" }
    $Watch = Start-Process -FilePath $NpmExe -ArgumentList @("run", "dev") -WorkingDirectory (Join-Path $Repo "extension") -PassThru -NoNewWindow
  }

  & $Chrome "--user-data-dir=$Udd" "--disable-extensions-except=$ExtDir" "--load-extension=$ExtDir" "--window-size=1360,900" $Fixture
} finally {
  if ($Watch -and -not $Watch.HasExited) { Stop-Process -Id $Watch.Id -Force -ErrorAction SilentlyContinue }
  foreach ($name in $SavedEnv.Keys) {
    [Environment]::SetEnvironmentVariable($name, $SavedEnv[$name], "Process")
  }
  if ($PreviousManifest) {
    & reg add $RegPath /ve /t REG_SZ /d $PreviousManifest /f | Out-Null
  } else {
    & reg delete $RegPath /f 2>$null | Out-Null
  }
}
