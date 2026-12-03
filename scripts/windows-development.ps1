param([ValidateSet('Install','Build','Package','Dev','Test')][string]$Action = 'Install')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
$nodeDir = Join-Path $PWD 'packaging/windows-runtime/node'
$pythonDir = Join-Path $PWD 'packaging/windows-runtime/python'
$pnpmEntry = Join-Path $PWD 'packaging/windows-build-tools/pnpm/bin/pnpm.cjs'
if (-not (Test-Path $pnpmEntry)) { throw 'Use the Windows development source bundle, which includes packaging/windows-build-tools/pnpm.' }
$env:PATH = "$nodeDir;$pythonDir;$pythonDir/Scripts;$env:PATH"
$env:THERMAL_ICEPAK_PYTHON = Join-Path $pythonDir 'python.exe'
$env:THERMAL_REPORT_PYTHON = $env:THERMAL_ICEPAK_PYTHON
$nodeExe = Join-Path $nodeDir 'node.exe'
function Invoke-Pnpm {
  & $nodeExe $pnpmEntry @args
  if ($LASTEXITCODE -ne 0) { throw "pnpm failed (exit $LASTEXITCODE)" }
}
switch ($Action) {
  'Install' { Invoke-Pnpm install --frozen-lockfile }
  'Build' { Invoke-Pnpm build }
  'Package' { Invoke-Pnpm package:win }
  'Dev' { Invoke-Pnpm dev:desktop }
  'Test' {
    Invoke-Pnpm build
    & $nodeExe --test tests/model-preparations.test.mjs tests/engineering-evidence-ui.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Node tests failed' }
    & $env:THERMAL_ICEPAK_PYTHON -m unittest discover -s plugins/icepak-pyaedt/tests -v
    if ($LASTEXITCODE -ne 0) { throw 'Python tests failed' }
  }
}
