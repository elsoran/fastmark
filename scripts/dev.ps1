# One-command local dev launcher (Windows):
# 1. Builds the Rust bridge + tunnelstub in debug mode (fast incremental builds)
# 2. Builds the extension in dev mode (open shadow root) + starts watch rebuilds
# 3. Registers native messaging in a throwaway Chrome profile with FASTMARK_TUNNEL_STUB=1
# 4. Launches Chrome straight onto the test fixture page
$ErrorActionPreference = "Stop"
$Repo = Split-Path -Parent $PSScriptRoot
$ExtDir = Join-Path $Repo "extension\dist"
$DevRoot = Join-Path $env:TEMP "fastmark-dev"
$Udd = Join-Path $DevRoot "chrome-profile"
$HomeDir = Join-Path $DevRoot "home"
$ExtId = "aflgfjllgfpgcapimgbblemfebaifbfj"
$HostName = "dev.fastmark.bridge"

New-Item -ItemType Directory -Force -Path $Udd, $HomeDir | Out-Null

Write-Host "[1/4] Building Rust bridge + tunnelstub..." -ForegroundColor Cyan
Push-Location (Join-Path $Repo "bridge")
cargo build --bins
Pop-Location
$Bridge = Join-Path $Repo "bridge\target\debug\fastmark.exe"
$Stub = Join-Path $Repo "bridge\target\debug\tunnelstub.exe"

Write-Host "[2/4] Building extension (dev)..." -ForegroundColor Cyan
Push-Location (Join-Path $Repo "extension")
npm run build:dev
Pop-Location

Write-Host "[3/4] Registering native messaging host..." -ForegroundColor Cyan
$ManifestPath = Join-Path $DevRoot "$HostName.json"
@{
  name = $HostName
  description = "Fastmark bridge (dev)"
  path = $Bridge
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtId/")
} | ConvertTo-Json | Set-Content -Path $ManifestPath -Encoding utf8
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\$HostName" /ve /t REG_SZ /d $ManifestPath /f | Out-Null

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
Write-Host "[4/4] Starting extension watcher + Chrome (instant local stub tunnel)..." -ForegroundColor Green
Write-Host "      Tip: after editing extension/src, click Reload in chrome://extensions." -ForegroundColor DarkGray

$env:FASTMARK_HOME = $HomeDir
$env:FASTMARK_CLOUDFLARED = $Stub
$env:FASTMARK_TUNNEL_STUB = "1"

$Watch = Start-Process -FilePath "npm" -ArgumentList @("run", "dev") -WorkingDirectory (Join-Path $Repo "extension") -PassThru -NoNewWindow
try {
  & $Chrome "--user-data-dir=$Udd" "--disable-extensions-except=$ExtDir" "--load-extension=$ExtDir" "--window-size=1360,900" $Fixture
} finally {
  if ($Watch -and -not $Watch.HasExited) { Stop-Process -Id $Watch.Id -Force -ErrorAction SilentlyContinue }
}
