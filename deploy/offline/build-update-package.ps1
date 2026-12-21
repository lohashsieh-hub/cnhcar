[CmdletBinding()]
param(
    [string]$ReleaseTag,
    [string]$SourceOfflineVersion,
    [string]$OfflineVersion,
    [string]$OutputDirectory,
    [string]$TargetUbuntu = '24.04'
)

$ErrorActionPreference = 'Stop'

function Invoke-CheckedCommand {
    param([Parameter(Mandatory=$true)][string]$Executable,[Parameter(Mandatory=$true)][string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE." }
}

function Select-MenuItem {
    param([Parameter(Mandatory=$true)][object[]]$Items,[Parameter(Mandatory=$true)][string]$Prompt)
    $selection = Read-Host $Prompt
    [int]$index = 0
    if (-not [int]::TryParse($selection, [ref]$index) -or $index -lt 1 -or $index -gt $Items.Count) {
        throw "Invalid selection: $selection"
    }
    return $Items[$index - 1]
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
foreach ($tool in @('git','docker','tar')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Required tool '$tool' is not installed or not on PATH." }
}

if ([string]::IsNullOrWhiteSpace($ReleaseTag)) {
    $releaseTags = @(& git -C $repoRoot tag --sort=-version:refname)
    if ($releaseTags.Count -eq 0) { throw 'No local Git tags were found.' }
    for ($i = 0; $i -lt $releaseTags.Count; $i++) { Write-Host ("  {0}. {1}" -f ($i + 1), $releaseTags[$i]) }
    $ReleaseTag = Select-MenuItem -Items $releaseTags -Prompt 'Enter tag number'
}
if ([string]::IsNullOrWhiteSpace($SourceOfflineVersion)) {
    $SourceOfflineVersion = Read-Host 'Currently installed offline package version'
}
if ([string]::IsNullOrWhiteSpace($OfflineVersion)) {
    $OfflineVersion = Read-Host 'New offline package version'
}
if ($SourceOfflineVersion -notmatch '^\d+\.\d+\.\d+$' -or $OfflineVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw 'Offline versions must use numeric major.minor.patch format.'
}

$tagCommit = (& git -C $repoRoot rev-parse --verify "$ReleaseTag^{commit}").Trim()
if ($LASTEXITCODE -ne 0 -or -not $tagCommit) { throw "Could not resolve tag $ReleaseTag." }

Invoke-CheckedCommand -Executable 'docker' -Arguments @('info','--format','{{.ServerVersion}}')
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path (Join-Path $PSScriptRoot 'artifacts\updates') ("{0}-to-{1}-{2}" -f $SourceOfflineVersion, $OfflineVersion, (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
$deliveryChecksumPath = Join-Path $outputPath 'DELIVERY-SHA256.txt'
if (Test-Path -LiteralPath $deliveryChecksumPath) {
    throw "Refusing to overwrite existing delivery checksum manifest: $deliveryChecksumPath"
}
$archiveName = "cnhcar-update-$SourceOfflineVersion-to-$OfflineVersion.tar.gz"
New-Item -ItemType Directory -Force -Path $outputPath | Out-Null

$workRoot = Join-Path ([IO.Path]::GetTempPath()) ("cnhcar-update-" + [guid]::NewGuid().ToString('N'))
$sourceDirectory = Join-Path $workRoot 'source'
$bundleDirectory = Join-Path $workRoot 'bundle'
$archiveSource = Join-Path $workRoot 'source.tar'
$stagedArchive = Join-Path $workRoot $archiveName
New-Item -ItemType Directory -Path $sourceDirectory, $bundleDirectory | Out-Null

$apiImage = "cnhcar-offline-api:$OfflineVersion"
$webImage = "cnhcar-offline-web:$OfflineVersion"
$databaseImage = "cnhcar-offline-postgres:$OfflineVersion"

try {
    Invoke-CheckedCommand -Executable 'git' -Arguments @('-C',$repoRoot,'archive','--format=tar',"--output=$archiveSource",$ReleaseTag)
    Invoke-CheckedCommand -Executable 'tar' -Arguments @('-xf',$archiveSource,'-C',$sourceDirectory)
    Invoke-CheckedCommand -Executable 'docker' -Arguments @('build','--platform','linux/amd64','--tag',$apiImage,'--file',(Join-Path $sourceDirectory 'backend\Dockerfile'),(Join-Path $sourceDirectory 'backend'))
    Invoke-CheckedCommand -Executable 'docker' -Arguments @('build','--platform','linux/amd64','--tag',$webImage,'--file',(Join-Path $sourceDirectory 'frontend\Dockerfile'),(Join-Path $sourceDirectory 'frontend'))
    & docker image inspect postgres:16-alpine *> $null
    if ($LASTEXITCODE -ne 0) { Invoke-CheckedCommand -Executable 'docker' -Arguments @('pull','--platform','linux/amd64','postgres:16-alpine') }
    Invoke-CheckedCommand -Executable 'docker' -Arguments @('image','tag','postgres:16-alpine',$databaseImage)
    Invoke-CheckedCommand -Executable 'docker' -Arguments @('save','--output',(Join-Path $bundleDirectory 'images.tar'),$apiImage,$webImage,$databaseImage)
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'update.sh') -Destination (Join-Path $bundleDirectory 'update.sh')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination (Join-Path $bundleDirectory 'README.md')

    $metadata = @(
        'FORMAT_VERSION=2'
        "OFFLINE_VERSION=$OfflineVersion"
        "SOURCE_OFFLINE_VERSION=$SourceOfflineVersion"
        "RELEASE_TAG=$ReleaseTag"
        "SOURCE_COMMIT=$tagCommit"
        "TARGET_UBUNTU=$TargetUbuntu"
        'TARGET_ARCH=amd64'
        "BUILT_UTC=$([DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'))"
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $bundleDirectory 'METADATA'), "$metadata`n", (New-Object Text.UTF8Encoding($false)))

    $checksumLines = @()
    Get-ChildItem -LiteralPath $bundleDirectory -File -Recurse | Sort-Object FullName | ForEach-Object {
        $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $relativePath = $_.FullName.Substring($bundleDirectory.TrimEnd('\').Length + 1).Replace('\','/')
        $checksumLines += "$hash  $relativePath"
    }
    [IO.File]::WriteAllLines((Join-Path $bundleDirectory 'SHA256SUMS'), $checksumLines, (New-Object Text.UTF8Encoding($false)))
    Invoke-CheckedCommand -Executable 'tar' -Arguments @('-czf',$stagedArchive,'-C',$workRoot,'bundle')
    $finalPath = Join-Path $outputPath $archiveName
    Move-Item -LiteralPath $stagedArchive -Destination $finalPath
    $archiveHash = (Get-FileHash -LiteralPath $finalPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllLines(
        $deliveryChecksumPath,
        @("$archiveHash  $archiveName"),
        [System.Text.Encoding]::ASCII
    )
    Write-Host "Created $finalPath"
    Write-Host "Created $deliveryChecksumPath"
    Write-Host "Update $SourceOfflineVersion -> $OfflineVersion from $ReleaseTag"
}
finally {
    if (Test-Path -LiteralPath $workRoot) { Remove-Item -LiteralPath $workRoot -Recurse -Force }
}
