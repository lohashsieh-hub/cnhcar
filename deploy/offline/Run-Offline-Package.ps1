$ErrorActionPreference = 'Stop'
$launcherPath = Join-Path $PSScriptRoot 'Run-CNHCAR-Offline.ps1'

try {
    if (-not (Test-Path -LiteralPath $launcherPath -PathType Leaf)) {
        throw "Offline launcher was not found: $launcherPath"
    }

    & $launcherPath
}
catch {
    Write-Host ''
    Write-Host "Offline tool failed: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    Write-Host ''
    [void](Read-Host 'Press Enter to close this window')
}
