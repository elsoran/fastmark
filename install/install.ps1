# Fastmark app installer for Windows.
#   irm https://github.com/elsoran/fastmark/releases/latest/download/install.ps1 | iex
# Downloads the bridge and a pinned cloudflared, verifies both against the
# signed checksum file, installs them in %LOCALAPPDATA%\Fastmark and registers
# the native messaging host for every installed Chromium browser.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = if ($env:FASTMARK_REPO) { $env:FASTMARK_REPO } else { 'elsoran/fastmark' }
# The release this script came from (the release workflow fills in the tag).
$Base = if ($env:FASTMARK_RELEASE_BASE) { $env:FASTMARK_RELEASE_BASE } else { "https://github.com/$Repo/releases/download/__RELEASE_TAG__" }
$StoreId = 'jdpnnhjkimhlapdjoeddhbfkjefcdnog'
# CRX/unpacked ID, legacy unpacked ID (pre-CRX key), and Chrome Web Store item ID.
$ExtensionId = if ($env:FASTMARK_EXTENSION_ID) { $env:FASTMARK_EXTENSION_ID } else { "blcknldghciojbeecjpdpllheeghleoi,aflgfjllgfpgcapimgbblemfebaifbfj,$StoreId" }
$StoreUrl = "https://chromewebstore.google.com/detail/$StoreId"
$Home_ = if ($env:FASTMARK_HOME) { $env:FASTMARK_HOME } else { Join-Path $env:LOCALAPPDATA 'Fastmark' }
$Signer = 'fastmark-release'
$PubKey = '__RELEASE_PUBKEY__'

function Fail($msg) { Write-Host "fastmark install: $msg" -ForegroundColor Red; exit 1 }

$arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'amd64' } 'ARM64' { 'arm64' } default { Fail "unsupported CPU $env:PROCESSOR_ARCHITECTURE" } }
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("fastmark-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null

function Fetch($url, $out) {
  # A local folder (or file:// URL) works too, e.g. a release downloaded with gh for a private repo.
  if ($url -match '^(file:|[A-Za-z]:[\\/]|\\\\)') {
    $path = $url -replace '^file:///?', ''
    try { Copy-Item -LiteralPath $path -Destination $out -ErrorAction Stop } catch { Fail "download failed: $url" }
    return
  }
  try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out } catch { Fail "download failed: $url" }
}

try {
  Write-Host "Downloading Fastmark for windows/$arch..."
  Fetch "$Base/SHA256SUMS" "$tmp\SHA256SUMS"
  Fetch "$Base/SHA256SUMS.sig" "$tmp\SHA256SUMS.sig"
  Fetch "$Base/cloudflared-version" "$tmp\cloudflared-version"

  if ($env:FASTMARK_SKIP_SIGNATURE -eq '1') {
    Write-Host 'warning: signature check skipped (FASTMARK_SKIP_SIGNATURE=1)'
  } else {
    $sshKeygen = Get-Command ssh-keygen -ErrorAction SilentlyContinue
    if (-not $sshKeygen) { Fail 'ssh-keygen (OpenSSH client) is required to verify the release signature' }
    Set-Content -Path "$tmp\allowed_signers" -Value "$Signer $PubKey" -Encoding ascii
    $p = Start-Process -FilePath $sshKeygen.Source -ArgumentList @('-Y','verify','-f',"`"$tmp\allowed_signers`"",'-I',$Signer,'-n','file','-s',"`"$tmp\SHA256SUMS.sig`"") `
      -RedirectStandardInput "$tmp\SHA256SUMS" -RedirectStandardOutput "$tmp\verify.out" -RedirectStandardError "$tmp\verify.err" -NoNewWindow -Wait -PassThru
    if ($p.ExitCode -ne 0) { Fail 'release signature check failed' }
  }

  $sums = @{}
  foreach ($line in Get-Content "$tmp\SHA256SUMS") {
    $parts = $line -split '\s+', 2
    if ($parts.Count -eq 2) { $sums[$parts[1].TrimStart('*')] = $parts[0].ToLower() }
  }
  function Verify($name, $file) {
    if (-not $sums.ContainsKey($name)) { Fail "no checksum for $name" }
    $got = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLower()
    if ($got -ne $sums[$name]) { Fail "checksum mismatch for $name" }
  }

  $bin = "fastmark_windows_$arch.exe"
  Fetch "$Base/$bin" "$tmp\fastmark.exe"
  Verify $bin "$tmp\fastmark.exe"

  $cfver = (Get-Content "$tmp\cloudflared-version" -Raw).Trim()
  # cloudflared ships no Windows arm64 build; the amd64 one runs under emulation.
  $cfasset = "cloudflared-windows-amd64.exe"
  $cfBase = if ($env:FASTMARK_CLOUDFLARED_BASE) { $env:FASTMARK_CLOUDFLARED_BASE } else { "https://github.com/cloudflare/cloudflared/releases/download/$cfver" }
  Fetch "$cfBase/$cfasset" "$tmp\cloudflared.exe"
  Verify $cfasset "$tmp\cloudflared.exe"

  # The extension, for loading unpacked: the app unpacks it into a fixed folder.
  $extZip = $sums.Keys | Where-Object { $_ -match '^fastmark-extension-[0-9].*\.zip$' } | Select-Object -First 1
  $extArgs = @()
  if ($extZip) {
    Fetch "$Base/$extZip" "$tmp\extension.zip"
    Verify $extZip "$tmp\extension.zip"
    $extArgs = @('--extension-zip', "$tmp\extension.zip")
  }

  New-Item -ItemType Directory -Force -Path $Home_ | Out-Null
  Move-Item -Force "$tmp\fastmark.exe" (Join-Path $Home_ 'fastmark.exe')
  Move-Item -Force "$tmp\cloudflared.exe" (Join-Path $Home_ 'cloudflared.exe')
  # fastmark update checks new releases against this key.
  Set-Content -Path (Join-Path $Home_ 'allowed_signers') -Value "$Signer $PubKey" -Encoding ascii
  Write-Host "Installed to $Home_"

  & (Join-Path $Home_ 'fastmark.exe') install --extension-id $ExtensionId @extArgs
  switch ($LASTEXITCODE) {
    0 { Write-Host 'Fastmark is ready. Open the extension to start a review session.' }
    4 {
      Write-Host 'Install the Fastmark extension to finish setup.'
      if ($extZip) { Write-Host "To load it unpacked: open your browser's extensions page, turn on Developer mode, choose Load unpacked and pick $Home_\extension. After each update, click Reload there." }
      if ($env:FASTMARK_NO_OPEN -ne '1') { Start-Process $StoreUrl }
      Write-Host $StoreUrl
    }
    3 { Fail 'no supported browser found (Chrome, Edge, Brave, Chromium, Vivaldi)' }
    default { Fail "registering with the browser failed (run $Home_\fastmark.exe doctor)" }
  }
  Write-Host "Command line: $Home_\fastmark.exe status | doctor | update | quit | uninstall"
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
