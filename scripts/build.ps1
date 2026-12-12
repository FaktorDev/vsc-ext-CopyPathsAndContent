$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $root 'ext')
try {
    New-Item -ItemType Directory -Force (Join-Path $root 'artifacts') | Out-Null
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed' }
    npm test
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
    npm run package
    if ($LASTEXITCODE -ne 0) { throw 'VSIX packaging failed' }
    Write-Host "VSIX: $(Join-Path $root 'artifacts/faktor-ai-r03.vsix')"
} finally { Pop-Location }
