[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$DumpPath,

    [Parameter(Mandatory = $true)]
    [string]$OutputPath,

    [Parameter(Mandatory = $true)]
    [string]$ApiImage,

    [Parameter(Mandatory = $true)]
    [string]$DatabaseImage
)

$ErrorActionPreference = 'Stop'

function Invoke-CheckedDocker {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)

    & docker @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed: docker $($Arguments -join ' ')"
    }
}

$dumpPath = (Resolve-Path -LiteralPath $DumpPath).Path
$outputPath = [System.IO.Path]::GetFullPath($OutputPath)
$outputDirectory = [System.IO.Path]::GetDirectoryName($outputPath)
if (-not (Test-Path -LiteralPath $outputDirectory)) {
    New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
}

$workingDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ('cnhcar-master-data-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $workingDirectory | Out-Null
$workingMount = $workingDirectory.Replace('\', '/')
$dumpMount = $dumpPath.Replace('\', '/')
$networkName = 'cnhcar-seed-' + [guid]::NewGuid().ToString('N')
$containerName = 'cnhcar-seed-db-' + [guid]::NewGuid().ToString('N')
$databasePassword = [guid]::NewGuid().ToString('N')
$networkCreated = $false
$containerStarted = $false

try {
    $toc = & docker run --rm --platform linux/amd64 `
        --mount "type=bind,source=$dumpMount,target=/seed.dump,readonly" `
        $DatabaseImage pg_restore --list /seed.dump
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not read the master-data dump archive.'
    }

    $entries = @($toc | Where-Object { $_ -match '^\d+;\s' })
    $expectedTables = @('daily_itinerary_templates', 'medical_institutions', 'persons', 'units', 'vehicles')
    $expectedSequences = @('medical_institutions_id_seq', 'persons_id_seq', 'units_id_seq', 'vehicles_id_seq')
    $tableEntries = @($entries | Where-Object { $_ -match '\sTABLE DATA public ' })
    $sequenceEntries = @($entries | Where-Object { $_ -match '\sSEQUENCE SET public ' })
    $unexpectedEntries = @($entries | Where-Object {
        $_ -notmatch '\sTABLE DATA public (daily_itinerary_templates|medical_institutions|persons|units|vehicles) postgres$' -and
        $_ -notmatch '\sSEQUENCE SET public (medical_institutions_id_seq|persons_id_seq|units_id_seq|vehicles_id_seq) postgres$'
    })
    $actualTables = @($tableEntries | ForEach-Object {
        if ($_ -match '\sTABLE DATA public ([^\s]+)\s') { $Matches[1] }
    } | Sort-Object)
    $actualSequences = @($sequenceEntries | ForEach-Object {
        if ($_ -match '\sSEQUENCE SET public ([^\s]+)\s') { $Matches[1] }
    } | Sort-Object)
    if ($unexpectedEntries.Count -gt 0 -or
        (Compare-Object $expectedTables $actualTables).Count -gt 0 -or
        (Compare-Object $expectedSequences $actualSequences).Count -gt 0) {
        throw 'The dump must contain only the approved master-data tables and their serial sequences.'
    }

    Invoke-CheckedDocker -Arguments @('network', 'create', $networkName)
    $networkCreated = $true

    Invoke-CheckedDocker -Arguments @(
        'run', '--detach', '--platform', 'linux/amd64',
        '--name', $containerName,
        '--network', $networkName,
        '--tmpfs', '/var/lib/postgresql/data:rw,size=512m',
        '--mount', "type=bind,source=$dumpMount,target=/seed.dump,readonly",
        '--mount', "type=bind,source=$workingMount,target=/out",
        '--env', "POSTGRES_PASSWORD=$databasePassword",
        '--env', 'POSTGRES_DB=cnhcar',
        $DatabaseImage
    ) | Out-Null
    $containerStarted = $true

    $databaseReady = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        & docker exec $containerName pg_isready -U postgres -d cnhcar *> $null
        if ($LASTEXITCODE -eq 0) {
            $databaseReady = $true
            break
        }
        Start-Sleep -Seconds 1
    }
    if (-not $databaseReady) {
        throw 'Temporary PostgreSQL did not become ready.'
    }

    $databaseUrl = "postgresql://postgres:$databasePassword@$containerName`:5432/cnhcar"
    Invoke-CheckedDocker -Arguments @(
        'run', '--rm', '--platform', 'linux/amd64',
        '--network', $networkName,
        '--env', "DATABASE_URL=$databaseUrl",
        $ApiImage, 'npm', 'run', 'db:init'
    )

    Invoke-CheckedDocker -Arguments @(
        'exec', $containerName,
        'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'cnhcar',
        '-c', 'TRUNCATE TABLE public.daily_itinerary_templates'
    ) | Out-Null
    Invoke-CheckedDocker -Arguments @(
        'exec', $containerName,
        'pg_restore', '-U', 'postgres', '-d', 'cnhcar',
        '--data-only', '--no-owner', '--no-acl', '--exit-on-error', '/seed.dump'
    )

    $counts = & docker exec $containerName psql -A -t -U postgres -d cnhcar -c "SELECT (SELECT count(*) FROM public.units) || '|' || (SELECT count(*) FROM public.persons) || '|' || (SELECT count(*) FROM public.vehicles) || '|' || (SELECT count(*) FROM public.medical_institutions) || '|' || (SELECT count(*) FROM public.daily_itinerary_templates);"
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not verify the imported master-data rows.'
    }
    $countValues = (($counts -join '').Trim() -split '\|') | ForEach-Object { [int]$_ }
    if ($countValues.Count -ne 5 -or $countValues.Where({ $_ -le 0 }).Count -gt 0) {
        throw 'The dump must contain records for all five approved master-data tables.'
    }

    Invoke-CheckedDocker -Arguments @(
        'exec', $containerName,
        'pg_dump', '-U', 'postgres', '-d', 'cnhcar',
        '--data-only', '--column-inserts', '--no-owner', '--no-acl',
        '--table=public.units', '--table=public.persons', '--table=public.vehicles',
        '--table=public.medical_institutions', '--table=public.daily_itinerary_templates',
        '--file=/out/master-data.sql'
    )

    $generatedSqlPath = Join-Path $workingDirectory 'master-data.sql'
    $sql = [System.IO.File]::ReadAllText($generatedSqlPath, [System.Text.Encoding]::UTF8)
    $templatePattern = '(?m)^(INSERT INTO public\.daily_itinerary_templates \([^\r\n]+\) VALUES [^\r\n]*);$'
    $templateCount = [regex]::Matches($sql, $templatePattern).Count
    if ($templateCount -ne $countValues[4]) {
        throw 'Could not safely prepare every daily itinerary template for import.'
    }
    $templateUpsert = '$1 ON CONFLICT (trip_type, slot_no) DO UPDATE SET scheduled_start_time = EXCLUDED.scheduled_start_time, scheduled_end_time = EXCLUDED.scheduled_end_time, vehicle_id = EXCLUDED.vehicle_id, driver_person_id = EXCLUDED.driver_person_id, updated_at = EXCLUDED.updated_at;'
    $sql = [regex]::Replace($sql, $templatePattern, $templateUpsert)

    $transactionPrefix = "BEGIN;`nSET LOCAL session_replication_role = replica;`n"
    $transactionSuffix = @'
SET LOCAL session_replication_role = origin;
DO $seed_validation$
BEGIN
  IF EXISTS (SELECT 1 FROM public.units child WHERE child.parent_unit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units parent WHERE parent.id = child.parent_unit_id)) THEN RAISE EXCEPTION 'Invalid unit parent reference in master-data seed'; END IF;
  IF EXISTS (SELECT 1 FROM public.persons p WHERE p.unit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.id = p.unit_id)) THEN RAISE EXCEPTION 'Invalid person unit reference in master-data seed'; END IF;
  IF EXISTS (SELECT 1 FROM public.vehicles v WHERE v.owner_unit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.id = v.owner_unit_id)) THEN RAISE EXCEPTION 'Invalid vehicle owner reference in master-data seed'; END IF;
  IF EXISTS (SELECT 1 FROM public.daily_itinerary_templates t WHERE (t.vehicle_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = t.vehicle_id)) OR (t.driver_person_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.persons p WHERE p.id = t.driver_person_id))) THEN RAISE EXCEPTION 'Invalid daily itinerary reference in master-data seed'; END IF;
END
$seed_validation$;
COMMIT;
'@

    [System.IO.File]::WriteAllText(
        $outputPath,
        $transactionPrefix + $sql + "`n" + $transactionSuffix,
        (New-Object System.Text.UTF8Encoding($false))
    )
    Write-Host "Prepared approved master-data tables: units=$($countValues[0]), persons=$($countValues[1]), vehicles=$($countValues[2]), medical_institutions=$($countValues[3]), daily_itinerary_templates=$($countValues[4])."
}
finally {
    if ($containerStarted) {
        & docker rm -f $containerName *> $null
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'Could not remove the temporary master-data PostgreSQL container.'
        }
    }
    if ($networkCreated) {
        & docker network rm $networkName *> $null
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'Could not remove the temporary master-data Docker network.'
        }
    }
    if (Test-Path -LiteralPath $workingDirectory) {
        Remove-Item -LiteralPath $workingDirectory -Recurse -Force
    }
}
