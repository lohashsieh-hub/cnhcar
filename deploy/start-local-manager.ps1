$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot

Push-Location $ProjectRoot
try {
    Write-Host 'Building the local release manager UI...'
    & npm.cmd --prefix frontend run build:local-manager
    if ($LASTEXITCODE -ne 0) { throw 'The local manager UI build failed.' }

    Write-Host 'Starting CNHCAR local manager. Open http://127.0.0.1:4178 after the server starts.'
    & npm.cmd --prefix backend run manager:local
    if ($LASTEXITCODE -ne 0) { throw 'The local manager stopped with an error.' }
}
finally {
    Pop-Location
}
