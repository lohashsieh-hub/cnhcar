[CmdletBinding()]
param(
    [string]$ReleaseTag,

    [string]$OutputDirectory,

    [string]$DumpPath
)

$ErrorActionPreference = 'Stop'

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Executable failed with exit code $LASTEXITCODE."
    }
}

function Select-MenuItem {
    param(
        [Parameter(Mandatory = $true)][object[]]$Items,
        [Parameter(Mandatory = $true)][string]$Prompt
    )

    $selection = Read-Host $Prompt
    [int]$index = 0
    if (-not [int]::TryParse($selection, [ref]$index) -or $index -lt 1 -or $index -gt $Items.Count) {
        throw "Invalid selection: $selection"
    }

    return $Items[$index - 1]
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$artifactsDirectory = Join-Path $PSScriptRoot 'artifacts'
$masterDataDirectory = Join-Path $PSScriptRoot 'artifacts\master-data'

foreach ($tool in @('git', 'docker', 'tar')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Required tool '$tool' is not installed or not on PATH."
    }
}

if ([string]::IsNullOrWhiteSpace($ReleaseTag)) {
    $releaseTags = @(& git -C $repoRoot tag --sort=-version:refname)
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not list local Git tags.'
    }
    if ($releaseTags.Count -eq 0) {
        throw 'No local Git tags were found. Fetch the tested release tag through the existing Git workflow first.'
    }

    Write-Host 'Select a tested Git release tag:'
    for ($index = 0; $index -lt $releaseTags.Count; $index++) {
        Write-Host ("  {0}. {1}" -f ($index + 1), $releaseTags[$index])
    }
    $ReleaseTag = Select-MenuItem -Items $releaseTags -Prompt 'Enter tag number'
}

$localTags = @(& git -C $repoRoot tag --list)
if ($LASTEXITCODE -ne 0 -or $localTags -notcontains $ReleaseTag) {
    throw "Git tag $ReleaseTag is not available in this local repository. Fetch it through the existing Git workflow first."
}
$tagCommit = (& git -C $repoRoot rev-parse --verify "$ReleaseTag^{commit}")
if ($LASTEXITCODE -ne 0 -or -not $tagCommit) {
    throw "Could not resolve Git tag $ReleaseTag to a commit."
}
$tagCommit = $tagCommit.Trim()

if (-not (Test-Path -LiteralPath $masterDataDirectory -PathType Container)) {
    throw "Master-data dump directory is missing: $masterDataDirectory"
}
if (-not [string]::IsNullOrWhiteSpace($DumpPath)) {
    $masterDataDump = Get-Item -LiteralPath $DumpPath
    if (-not $masterDataDump.Name.StartsWith('cnhcar-master-data-') -or $masterDataDump.Extension -ne '.dump') {
        throw "Unsupported master-data dump file: $($masterDataDump.FullName)"
    }
}
else {
    $masterDataDumps = @(Get-ChildItem -LiteralPath $masterDataDirectory -Filter 'cnhcar-master-data-*.dump' -File |
        Sort-Object LastWriteTime -Descending)
    if ($masterDataDumps.Count -eq 0) {
        throw "No approved cnhcar-master-data-*.dump files were found in $masterDataDirectory"
    }
    if ($masterDataDumps.Count -eq 1) {
        $masterDataDump = $masterDataDumps[0]
    }
    else {
        Write-Host 'Select the approved initial-data snapshot to include:'
        for ($index = 0; $index -lt $masterDataDumps.Count; $index++) {
            Write-Host ("  {0}. {1} ({2})" -f ($index + 1), $masterDataDumps[$index].Name, $masterDataDumps[$index].LastWriteTime)
        }
        $masterDataDump = Select-MenuItem -Items $masterDataDumps -Prompt 'Enter snapshot number'
    }
}

$masterDataId = $masterDataDump.BaseName
if ($masterDataId -notmatch '^[A-Za-z0-9._-]+$') {
    throw "Unsupported master-data snapshot ID: $masterDataId"
}
$masterDataSourceHash = (Get-FileHash -LiteralPath $masterDataDump.FullName -Algorithm SHA256).Hash.ToLowerInvariant()

$versionMapPath = Join-Path $artifactsDirectory 'package-version-map.json'
$legacyVersions = [ordered]@{
    'v1.4.7' = '1.0.0'
    'v1.4.8' = '1.0.1'
}
$versionMap = [ordered]@{}
if (Test-Path -LiteralPath $versionMapPath -PathType Leaf) {
    try {
        $storedVersionMap = Get-Content -LiteralPath $versionMapPath -Raw | ConvertFrom-Json
    }
    catch {
        throw "Could not read package version map $versionMapPath`: $($_.Exception.Message)"
    }
    if ($null -eq $storedVersionMap -or $storedVersionMap -isnot [System.Management.Automation.PSCustomObject]) {
        throw "Package version map must be a JSON object: $versionMapPath"
    }
    foreach ($entry in $storedVersionMap.PSObject.Properties) {
        if ([string]::IsNullOrWhiteSpace($entry.Name) -or [string]$entry.Value -notmatch '^\d+\.\d+\.\d+$') {
            throw "Invalid tag/version entry in $versionMapPath`: $($entry.Name) -> $($entry.Value)"
        }
        $versionMap[$entry.Name] = [string]$entry.Value
    }
}
foreach ($legacyTag in $legacyVersions.Keys) {
    if ($versionMap.Contains($legacyTag) -and $versionMap[$legacyTag] -ne $legacyVersions[$legacyTag]) {
        throw "The historical version mapping for $legacyTag must remain $($legacyVersions[$legacyTag])."
    }
    $versionMap[$legacyTag] = $legacyVersions[$legacyTag]
}

if ($versionMap.Contains($ReleaseTag)) {
    $offlineVersion = $versionMap[$ReleaseTag]
}
else {
    $knownVersions = @($versionMap.Values)
    if (Test-Path -LiteralPath $artifactsDirectory -PathType Container) {
        $packageArchives = @(Get-ChildItem -LiteralPath $artifactsDirectory -Filter 'cnhcar-offline-*-ubuntu-24.04-amd64.tar.gz' -File -Recurse)
        foreach ($packageArchive in $packageArchives) {
            if ($packageArchive.Name -match '^cnhcar-offline-(\d+\.\d+\.\d+)-ubuntu-24\.04-amd64\.tar\.gz$') {
                $knownVersions += $Matches[1]
            }
        }
    }
    $latestVersion = $knownVersions | ForEach-Object { [version]$_ } | Sort-Object -Descending | Select-Object -First 1
    if ($null -eq $latestVersion) {
        $offlineVersion = '1.0.0'
    }
    else {
        $offlineVersion = '{0}.{1}.{2}' -f $latestVersion.Major, $latestVersion.Minor, ($latestVersion.Build + 1)
    }
    $versionMap[$ReleaseTag] = $offlineVersion
}

if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $safeTag = $ReleaseTag -replace '[^A-Za-z0-9._-]', '_'
    $safeSnapshot = $masterDataId -replace '[^A-Za-z0-9._-]', '_'
    $outputName = '{0}-{1}-{2}' -f (Get-Date -Format 'yyyyMMdd-HHmmssfff'), $safeTag, $safeSnapshot
    $OutputDirectory = Join-Path (Join-Path $artifactsDirectory 'packages') $outputName
}

Invoke-CheckedCommand -Executable 'docker' -Arguments @('info', '--format', '{{.ServerVersion}}')

$outputPath = [System.IO.Path]::GetFullPath($OutputDirectory)
$archiveName = "cnhcar-offline-$offlineVersion-ubuntu-24.04-amd64.tar.gz"
$archivePath = Join-Path $outputPath $archiveName
$deliveryChecksumPath = Join-Path $outputPath 'DELIVERY-SHA256.txt'
if (Test-Path -LiteralPath $archivePath) {
    throw "Refusing to overwrite existing package: $archivePath"
}
if (Test-Path -LiteralPath $deliveryChecksumPath) {
    throw "Refusing to overwrite existing delivery checksum manifest: $deliveryChecksumPath"
}
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null

$workRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("cnhcar-offline-" + [guid]::NewGuid().ToString('N'))
$sourceDirectory = Join-Path $workRoot 'source'
$bundleDirectory = Join-Path $workRoot 'bundle'
$debsDirectory = Join-Path $bundleDirectory 'docker-debs'
$archiveSource = Join-Path $workRoot 'source.tar'
$stagedArchive = Join-Path $workRoot $archiveName
New-Item -ItemType Directory -Path $sourceDirectory, $bundleDirectory, $debsDirectory | Out-Null

$apiImage = "cnhcar-offline-api:$offlineVersion"
$webImage = "cnhcar-offline-web:$offlineVersion"
$databaseImage = "cnhcar-offline-postgres:$offlineVersion"

try {
    Write-Host "Packaging $ReleaseTag ($tagCommit) as offline version $offlineVersion."
    Write-Host "Including master-data snapshot $masterDataId; the resulting archive contains controlled personnel and vehicle data."
    Invoke-CheckedCommand -Executable 'git' -Arguments @('-C', $repoRoot, 'archive', '--format=tar', "--output=$archiveSource", $ReleaseTag)
    Invoke-CheckedCommand -Executable 'tar' -Arguments @('-xf', $archiveSource, '-C', $sourceDirectory)

    Invoke-CheckedCommand -Executable 'docker' -Arguments @(
        'build', '--platform', 'linux/amd64', '--tag', $apiImage,
        '--file', (Join-Path $sourceDirectory 'backend\Dockerfile'),
        (Join-Path $sourceDirectory 'backend')
    )
    Invoke-CheckedCommand -Executable 'docker' -Arguments @(
        'build', '--platform', 'linux/amd64', '--tag', $webImage,
        '--file', (Join-Path $sourceDirectory 'frontend\Dockerfile'),
        (Join-Path $sourceDirectory 'frontend')
    )

    & docker image inspect postgres:16-alpine *> $null
    if ($LASTEXITCODE -ne 0) {
        Invoke-CheckedCommand -Executable 'docker' -Arguments @('pull', '--platform', 'linux/amd64', 'postgres:16-alpine')
    }
    Invoke-CheckedCommand -Executable 'docker' -Arguments @('image', 'tag', 'postgres:16-alpine', $databaseImage)
    & (Join-Path $PSScriptRoot 'prepare-master-data.ps1') `
        -DumpPath $masterDataDump.FullName `
        -OutputPath (Join-Path $bundleDirectory 'master-data.sql') `
        -ApiImage $apiImage `
        -DatabaseImage $databaseImage
    if (-not (Test-Path -LiteralPath (Join-Path $bundleDirectory 'master-data.sql') -PathType Leaf)) {
        throw 'Master-data SQL was not prepared.'
    }

    $aptScript = (Join-Path $PSScriptRoot 'download-docker-debs.sh').Replace('\', '/')
    $debsMount = $debsDirectory.Replace('\', '/')
    Invoke-CheckedCommand -Executable 'docker' -Arguments @(
        'run', '--rm', '--platform', 'linux/amd64',
        '--mount', "type=bind,source=$debsMount,target=/out",
        '--mount', "type=bind,source=$aptScript,target=/tmp/download-docker-debs.sh,readonly",
        'ubuntu:24.04', 'bash', '/tmp/download-docker-debs.sh'
    )

    Invoke-CheckedCommand -Executable 'docker' -Arguments @(
        'save', '--output', (Join-Path $bundleDirectory 'images.tar'),
        $apiImage, $webImage, $databaseImage
    )
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'compose.yml') -Destination (Join-Path $bundleDirectory 'compose.yml')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install.sh') -Destination (Join-Path $bundleDirectory 'install.sh')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination (Join-Path $bundleDirectory 'README.md')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\host-ops.py') -Destination (Join-Path $bundleDirectory 'host-ops.py')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\host-ops.service') -Destination (Join-Path $bundleDirectory 'host-ops.service')

    $apiImageId = (& docker image inspect --format '{{.Id}}' $apiImage).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect image $apiImage." }
    $webImageId = (& docker image inspect --format '{{.Id}}' $webImage).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect image $webImage." }
    $databaseImageId = (& docker image inspect --format '{{.Id}}' $databaseImage).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect image $databaseImage." }
    foreach ($image in @($apiImage, $webImage, $databaseImage)) {
        $platform = (& docker image inspect --format '{{.Os}}/{{.Architecture}}' $image).Trim()
        if ($LASTEXITCODE -ne 0 -or $platform -ne 'linux/amd64') {
            throw "Image $image has platform '$platform'; expected linux/amd64."
        }
    }

    $metadata = @(
        'FORMAT_VERSION=1'
        "OFFLINE_VERSION=$offlineVersion"
        "RELEASE_TAG=$ReleaseTag"
        "SOURCE_COMMIT=$tagCommit"
        "MASTER_DATA_ID=$masterDataId"
        "MASTER_DATA_SOURCE_SHA256=$masterDataSourceHash"
        'MASTER_DATA_TABLES=units,persons,vehicles,medical_institutions,daily_itinerary_templates'
        'TARGET_UBUNTU=24.04'
        'TARGET_ARCH=amd64'
        "API_IMAGE=$apiImage"
        "API_IMAGE_ID=$apiImageId"
        "WEB_IMAGE=$webImage"
        "WEB_IMAGE_ID=$webImageId"
        "DATABASE_IMAGE=$databaseImage"
        "DATABASE_IMAGE_ID=$databaseImageId"
        "BUILT_UTC=$([DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'))"
    ) -join "`n"
    [System.IO.File]::WriteAllText((Join-Path $bundleDirectory 'METADATA'), "$metadata`n", (New-Object System.Text.UTF8Encoding($false)))

    $checksumLines = @()
    Get-ChildItem -LiteralPath $bundleDirectory -File -Recurse |
        Sort-Object FullName |
        ForEach-Object {
            $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            $relativePath = $_.FullName.Substring($bundleDirectory.TrimEnd('\').Length + 1).Replace('\', '/')
            $checksumLines += "$hash  $relativePath"
        }
    [System.IO.File]::WriteAllLines((Join-Path $bundleDirectory 'SHA256SUMS'), $checksumLines, (New-Object System.Text.UTF8Encoding($false)))

    $tarCommand = @(
        '-czf', $stagedArchive,
        '-C', $workRoot,
        'bundle'
    )
    Invoke-CheckedCommand -Executable 'tar' -Arguments $tarCommand
    if (Test-Path -LiteralPath $archivePath) {
        throw "Refusing to overwrite package created by another process: $archivePath"
    }

    $versionMapJson = ConvertTo-Json -InputObject $versionMap -Depth 4
    $versionMapTempPath = "$versionMapPath.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [System.IO.File]::WriteAllText(
            $versionMapTempPath,
            "$versionMapJson`n",
            (New-Object System.Text.UTF8Encoding($false))
        )
        Move-Item -LiteralPath $versionMapTempPath -Destination $versionMapPath -Force
    }
    finally {
        if (Test-Path -LiteralPath $versionMapTempPath) {
            Remove-Item -LiteralPath $versionMapTempPath -Force
        }
    }
    $finalPath = Join-Path $outputPath $archiveName
    Move-Item -LiteralPath $stagedArchive -Destination $finalPath
    $archiveHash = (Get-FileHash -LiteralPath $finalPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllLines(
        $deliveryChecksumPath,
        @("$archiveHash  $archiveName"),
        [System.Text.Encoding]::ASCII
    )
    Write-Host "Created $finalPath"
    Write-Host "Created $deliveryChecksumPath"
    Write-Host "Release tag: $ReleaseTag"
    Write-Host "Source commit: $tagCommit"
    Write-Host "Offline package version: $offlineVersion"
}
finally {
    if (Test-Path -LiteralPath $workRoot) {
        Remove-Item -LiteralPath $workRoot -Recurse -Force
    }
}
