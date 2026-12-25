$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$releaseDir = Join-Path $root 'src-tauri\target\release'
$portableDir = Join-Path $releaseDir 'portable'
$stage = Join-Path $portableDir "Filebridge-Lan_${version}_x64-portable"
$archive = Join-Path $portableDir "Filebridge-Lan_${version}_x64-portable.zip"

Write-Host "Building portable Filebridge-Lan $version..."
Push-Location $root
try {
  npx tauri build --no-bundle
  if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
} finally {
  Pop-Location
}

$exe = Join-Path $releaseDir 'filebridge-lan.exe'
$dist = Join-Path $root 'dist'
if (-not (Test-Path -LiteralPath $exe)) { throw "missing executable: $exe" }
if (-not (Test-Path -LiteralPath (Join-Path $dist 'index.html'))) { throw 'missing built dist/index.html' }

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $stage 'filebridge-lan.exe')
Copy-Item -LiteralPath $dist -Destination (Join-Path $stage 'dist') -Recurse
Set-Content -LiteralPath (Join-Path $stage 'portable.mode') -Value $version -Encoding utf8
Copy-Item -LiteralPath (Join-Path $root 'docs\PORTABLE.md') -Destination (Join-Path $stage 'PORTABLE.md')

if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -Force
$sha = [System.Security.Cryptography.SHA256]::Create()
$stream = [System.IO.File]::OpenRead($archive)
try {
  $hash = ([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
} finally {
  $stream.Dispose()
  $sha.Dispose()
}
Write-Host "PORTABLE_BUILT $archive"
Write-Host "SHA256 $hash"
