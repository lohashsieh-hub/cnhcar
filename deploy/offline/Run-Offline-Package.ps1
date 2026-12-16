$ErrorActionPreference = 'Stop'
$builderPath = Join-Path $PSScriptRoot 'build-package.ps1'

try {
    if (-not (Test-Path -LiteralPath $builderPath -PathType Leaf)) {
        throw "Package builder was not found: $builderPath"
    }

    & $builderPath
}
catch {
    Write-Host ''
    Write-Host "Offline package build failed: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    Write-Host ''
    [void](Read-Host 'Press Enter to close this window')
}
