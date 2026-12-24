$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { throw 'vswhere.exe not found — install Visual Studio Build Tools with C++ workload.' }
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$callLine = '"{0}" -no_logo >nul && set' -f $vcvars
foreach ($line in (& cmd.exe /d /c $callLine)) {
    $idx = $line.IndexOf('=')
    if ($idx -gt 0) { Set-Item -Path ("Env:\" + $line.Substring(0, $idx)) -Value $line.Substring($idx + 1) }
}

Set-Location $root
Write-Host '1/3 npm install...'
& npm.cmd install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '2/3 cargo test...'
& cargo.exe test --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '3/3 tauri build (release + NSIS offline WebView2)...'
& npx.cmd tauri build
exit $LASTEXITCODE
