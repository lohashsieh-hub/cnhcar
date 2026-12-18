$ErrorActionPreference = 'Stop'

try {
    Write-Host 'CNHCAR Offline Tool' -ForegroundColor Cyan
    Write-Host ''
    Write-Host '1. Create a full installation / reinstall / disaster-rebuild package'
    Write-Host '2. Create an application update package'
    Write-Host 'Q. Quit'
    $choice = Read-Host 'Select an operation'

    switch ($choice.Trim().ToUpperInvariant()) {
        '1' {
            Write-Host ''
            Write-Host 'FULL PACKAGE: creates a clean install package and initial database; existing host data is not updated.'
            if ((Read-Host 'Continue? [y/N]').Trim().ToLowerInvariant() -notin @('y','yes')) { break }
            & (Join-Path $PSScriptRoot 'build-package.ps1')
        }
        '2' {
            Write-Host ''
            Write-Host 'UPDATE PACKAGE: creates application images for an existing CNHCAR installation.'
            if ((Read-Host 'Continue? [y/N]').Trim().ToLowerInvariant() -notin @('y','yes')) { break }
            & (Join-Path $PSScriptRoot 'build-update-package.ps1')
        }
        'Q' { break }
        default { throw "Invalid selection: $choice" }
    }
}
catch {
    Write-Host ''
    Write-Host "Offline tool failed: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    Write-Host ''
    [void](Read-Host 'Press Enter to close this window')
}
