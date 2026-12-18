# Tests install.ps1 against a local fake release: happy path, then tampered
# binary, tampered checksums, foreign signature, tampered cloudflared and
# tampered extension zip must all be rejected.
# Usage: install/test-install.ps1 <path-to-fastmark-binary>
param(
  [Parameter(Mandatory = $true)][string]$Binary
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$bin = (Resolve-Path -LiteralPath $Binary).Path
$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
  'AMD64' { 'amd64' }
  'ARM64' { 'arm64' }
  default { throw "unsupported CPU $env:PROCESSOR_ARCHITECTURE" }
}
$work = Join-Path ([IO.Path]::GetTempPath()) ("fastmark-install-test-" + [Guid]::NewGuid().ToString('N'))
$rel = Join-Path $work 'release'
$cf = Join-Path $work 'cf'
$extSrc = Join-Path $work 'ext-src'
New-Item -ItemType Directory -Force -Path $rel, $cf, $extSrc | Out-Null

# `fastmark install` registers Chrome via HKCU on Windows; snapshot and restore it.
$regPath = 'HKCU\Software\Google\Chrome\NativeMessagingHosts\dev.fastmark.bridge'
$prevReg = $null
$q = & reg query $regPath /ve 2>$null
if ($LASTEXITCODE -eq 0 -and $q) {
  $m = [regex]::Match(($q -join "`n"), 'REG_SZ\s+(.+)')
  if ($m.Success) { $prevReg = $m.Groups[1].Value.Trim() }
}

function Assert($condition, $message, $label = '') {
  if (-not $condition) {
    if ($label) {
      $p = Join-Path $work "out-$label.txt"
      if (Test-Path -LiteralPath $p) { Write-Host (Get-Content -LiteralPath $p -Raw) }
    }
    throw "FAIL: $message"
  }
}

function Add-Byte($path) {
  $fs = [IO.File]::Open($path, [IO.FileMode]::Append)
  try { $fs.WriteByte(0x78) } finally { $fs.Dispose() }
}

function Invoke-Installer($label) {
  $homeDir = Join-Path $work "home-$label"
  $localApp = Join-Path $work "local-$label"
  Remove-Item -LiteralPath $homeDir, $localApp -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path (Join-Path $localApp 'Google\Chrome\User Data\Default') | Out-Null
  New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
  $outFile = Join-Path $work "out-$label.txt"
  $names = @('FASTMARK_RELEASE_BASE', 'FASTMARK_CLOUDFLARED_BASE', 'FASTMARK_HOME', 'FASTMARK_NO_OPEN', 'LOCALAPPDATA')
  $saved = @{}
  foreach ($n in $names) { $saved[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
  try {
    $env:FASTMARK_RELEASE_BASE = $rel
    $env:FASTMARK_CLOUDFLARED_BASE = $cf
    $env:FASTMARK_HOME = Join-Path $homeDir 'Fastmark'
    $env:FASTMARK_NO_OPEN = '1'
    $env:LOCALAPPDATA = $localApp
    $pwsh = (Get-Process -Id $PID).Path
    & $pwsh -NoProfile -ExecutionPolicy Bypass -File $installer *> $outFile
    $code = $LASTEXITCODE
  } finally {
    foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }
  }
  return @{ Code = $code; Out = $outFile; Home = (Join-Path $homeDir 'Fastmark') }
}

try {
  $asset = "fastmark_windows_$arch.exe"
  $assetPath = Join-Path $rel $asset
  Copy-Item -LiteralPath $bin -Destination $assetPath
  $goodBin = Join-Path $work 'good-bin'
  Copy-Item -LiteralPath $bin -Destination $goodBin

  # Fake cloudflared: install.ps1 verifies and moves it, it is not executed.
  $cfAsset = 'cloudflared-windows-amd64.exe'
  $cfPath = Join-Path $cf $cfAsset
  [IO.File]::WriteAllText($cfPath, 'fake cloudflared')
  $goodCf = Join-Path $work 'good-cf'
  Copy-Item -LiteralPath $cfPath -Destination $goodCf
  [IO.File]::WriteAllText((Join-Path $rel 'cloudflared-version'), '2026.12.0')

  [IO.File]::WriteAllText((Join-Path $extSrc 'manifest.json'), '{"manifest_version":3,"name":"Fastmark","version":"0.0.1"}')
  [IO.File]::WriteAllText((Join-Path $extSrc 'background.js'), '// test')
  $extZipName = 'fastmark-extension-0.0.1.zip'
  $extZipPath = Join-Path $rel $extZipName
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($extSrc, $extZipPath)
  $goodExt = Join-Path $work 'good-ext.zip'
  Copy-Item -LiteralPath $extZipPath -Destination $goodExt

  $key = Join-Path $work 'key'
  $null | & ssh-keygen -q -t ed25519 -N '' -C 'fastmark-release' -f $key
  if ($LASTEXITCODE -ne 0) { throw 'ssh-keygen failed to create a test key' }

  $sumsPath = Join-Path $rel 'SHA256SUMS'
  $sigPath = Join-Path $rel 'SHA256SUMS.sig'
  function Update-Sums {
    $lines = @()
    foreach ($pair in @(@($asset, $assetPath), @($cfAsset, $cfPath), @($extZipName, $extZipPath))) {
      $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $pair[1]).Hash.ToLower()
      $lines += "$hash  $($pair[0])"
    }
    [IO.File]::WriteAllLines($sumsPath, $lines)
    Remove-Item -LiteralPath $sigPath -ErrorAction SilentlyContinue
    $null | & ssh-keygen -q -Y sign -f $key -n file $sumsPath 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'ssh-keygen failed to sign SHA256SUMS' }
  }
  Update-Sums
  $goodSums = Join-Path $work 'good-sums'
  $goodSig = Join-Path $work 'good-sig'
  Copy-Item -LiteralPath $sumsPath -Destination $goodSums
  Copy-Item -LiteralPath $sigPath -Destination $goodSig

  $pubLine = (Get-Content -LiteralPath "$key.pub" -Raw).Trim()
  $pub = ($pubLine -split '\s+')[0..1] -join ' '
  $installer = Join-Path $work 'install.ps1'
  $template = (Get-Content -LiteralPath (Join-Path $here 'install.ps1') -Raw).Replace('__RELEASE_PUBKEY__', $pub)
  [IO.File]::WriteAllText($installer, $template, (New-Object System.Text.UTF8Encoding($false)))

  # Happy path.
  $ok = Invoke-Installer 'ok'
  Assert ($ok.Code -eq 0) "happy path exited with $($ok.Code)" 'ok'
  $out = Get-Content -LiteralPath $ok.Out -Raw
  Assert ($out -match 'Install the Fastmark extension to finish setup\.') 'store prompt missing' 'ok'
  Assert ($out -match 'To load it unpacked') 'unpacked hint missing' 'ok'
  Assert (Test-Path -LiteralPath (Join-Path $ok.Home 'fastmark.exe')) 'fastmark.exe not installed' 'ok'
  Assert (Test-Path -LiteralPath (Join-Path $ok.Home 'cloudflared.exe')) 'cloudflared.exe not installed' 'ok'
  Assert (Test-Path -LiteralPath (Join-Path $ok.Home 'extension\manifest.json')) 'extension not unpacked' 'ok'
  $signers = Get-Content -LiteralPath (Join-Path $ok.Home 'allowed_signers') -Raw
  Assert ($signers -match '^fastmark-release ssh-ed25519 ') 'release key not recorded' 'ok'
  $manifestPath = Join-Path $ok.Home 'dev.fastmark.bridge.json'
  Assert (Test-Path -LiteralPath $manifestPath) 'native host manifest not written' 'ok'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  Assert ($manifest.name -eq 'dev.fastmark.bridge' -and $manifest.type -eq 'stdio') 'native host manifest fields wrong' 'ok'
  Assert ([IO.Path]::GetFullPath($manifest.path) -ieq [IO.Path]::GetFullPath((Join-Path $ok.Home 'fastmark.exe'))) 'native host manifest path wrong' 'ok'
  Assert ($manifest.allowed_origins -contains 'chrome-extension://aflgfjllgfpgcapimgbblemfebaifbfj/') 'manifest origin wrong' 'ok'
  $q = & reg query $regPath /ve 2>$null
  $m = [regex]::Match(($q -join "`n"), 'REG_SZ\s+(.+)')
  Assert ($m.Success -and ([IO.Path]::GetFullPath($m.Groups[1].Value.Trim()) -ieq [IO.Path]::GetFullPath($manifestPath))) 'registry does not point at the manifest' 'ok'
  Write-Host 'ok: happy path'

  # Tampered binary.
  Add-Byte $assetPath
  $r = Invoke-Installer 'tampered'
  Assert ($r.Code -ne 0) 'tampered binary accepted' 'tampered'
  Assert ((Get-Content -LiteralPath $r.Out -Raw) -match 'checksum mismatch') 'wrong error for tampered binary' 'tampered'
  Copy-Item -LiteralPath $goodBin -Destination $assetPath -Force
  Write-Host 'ok: tampered binary rejected'

  # Modified checksum file (signature no longer matches).
  $bad = @(Get-Content -LiteralPath $goodSums | ForEach-Object {
    $c = $_.Substring(0, 1)
    $n = if ($c -eq '0') { '1' } else { '0' }
    $n + $_.Substring(1)
  })
  [IO.File]::WriteAllLines($sumsPath, $bad)
  $r = Invoke-Installer 'badsums'
  Assert ($r.Code -ne 0) 'modified checksums accepted' 'badsums'
  Assert ((Get-Content -LiteralPath $r.Out -Raw) -match 'signature check failed') 'wrong error for modified sums' 'badsums'
  Copy-Item -LiteralPath $goodSums -Destination $sumsPath -Force
  Copy-Item -LiteralPath $goodSig -Destination $sigPath -Force
  Write-Host 'ok: modified checksum file rejected'

  # Foreign signature.
  $other = Join-Path $work 'other'
  $null | & ssh-keygen -q -t ed25519 -N '' -f $other
  Remove-Item -LiteralPath $sigPath -ErrorAction SilentlyContinue
  $null | & ssh-keygen -q -Y sign -f $other -n file $sumsPath 2>$null | Out-Null
  $r = Invoke-Installer 'badsig'
  Assert ($r.Code -ne 0) 'foreign signature accepted' 'badsig'
  Assert ((Get-Content -LiteralPath $r.Out -Raw) -match 'signature check failed') 'wrong error for foreign signature' 'badsig'
  Copy-Item -LiteralPath $goodSig -Destination $sigPath -Force
  Write-Host 'ok: foreign signature rejected'

  # Tampered cloudflared.
  Add-Byte $cfPath
  $r = Invoke-Installer 'badcf'
  Assert ($r.Code -ne 0) 'tampered cloudflared accepted' 'badcf'
  Assert ((Get-Content -LiteralPath $r.Out -Raw) -match "checksum mismatch for $cfAsset") 'wrong error for cloudflared' 'badcf'
  Copy-Item -LiteralPath $goodCf -Destination $cfPath -Force
  Write-Host 'ok: tampered cloudflared rejected'

  # Tampered extension zip.
  Add-Byte $extZipPath
  $r = Invoke-Installer 'badext'
  Assert ($r.Code -ne 0) 'tampered extension accepted' 'badext'
  Assert ((Get-Content -LiteralPath $r.Out -Raw) -match "checksum mismatch for $extZipName") 'wrong error for extension' 'badext'
  Copy-Item -LiteralPath $goodExt -Destination $extZipPath -Force
  Write-Host 'ok: tampered extension rejected'
} finally {
  if ($prevReg) {
    & reg add $regPath /ve /t REG_SZ /d $prevReg /f 2>$null | Out-Null
  } else {
    & reg delete $regPath /f 2>$null | Out-Null
  }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
