# IMS production nightly backup for the Windows host (Docker Desktop).
#
# 1. Runs pg_dump -Fc inside the prod db container with the container's own
#    POSTGRES_USER / POSTGRES_DB. No password is stored on the host and none
#    is printed.
# 2. Checks the archive inside the container (pg_restore --list must list
#    TABLE DATA entries), copies it out with docker cp, compares SHA-256 on
#    both sides, then deletes the container copy.
# 3. Writes DUMP.sha256, keeps the newest -KeepLocal nightly dumps (deploy
#    dumps such as *_pre-rc7.dump are never touched), copies the dump to
#    -OffsiteDir (OneDrive) and keeps the newest -KeepOffsite there.
# 4. Packs the uploaded pictures (products, company logo files) of the api
#    container the same way: uploads_*_nightly.tgz, newest -KeepFiles kept in
#    both places. A failure here is reported, but the database dump stays.
# 5. Appends one line to backup-log.txt and rewrites LAST-BACKUP-STATUS.txt
#    (local and offsite). On failure: status FAILED, a Windows notification
#    and exit code 1.
#
# Copy it to the folder "tools" inside the backup folder, outside the git
# checkout, and let Task Scheduler run it there: -BackupDir is the parent of the
# script's own folder. Windows PowerShell 5.1 compatible. ASCII only.
[CmdletBinding()]
param(
    [string]$Container = 'inventory-prod-postgres',
    [string]$FilesContainer = 'inventory-prod-api',
    [string]$BackupDir = '',
    [string]$OffsiteDir = '',
    [ValidateRange(1, 365)][int]$KeepLocal = 14,
    [ValidateRange(1, 365)][int]$KeepOffsite = 30,
    [ValidateRange(1, 365)][int]$KeepFiles = 7,
    [switch]$NoNotify
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Not a default in param(): Windows PowerShell 5.1 leaves $PSScriptRoot empty
# there when the script is started with -File, as Task Scheduler does.
if (-not $BackupDir) { $BackupDir = Split-Path -Parent $PSScriptRoot }

$LogFile = Join-Path $BackupDir 'backup-log.txt'
$StatusName = 'LAST-BACKUP-STATUS.txt'
$NightlyPattern = '^inventory_\d{8}T\d{6}Z_nightly\.dump$'
$FilesPattern = '^uploads_\d{8}T\d{6}Z_nightly\.tgz$'

function Get-UtcStamp([string]$Format) {
    return (Get-Date).ToUniversalTime().ToString($Format)
}

function Write-Log([string]$Message) {
    $line = '{0} {1}' -f (Get-UtcStamp 'yyyy-MM-ddTHH:mm:ssZ'), $Message
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    Write-Host $line
}

function Write-Status([string]$Text) {
    $dirs = @($BackupDir)
    if ($OffsiteDir) { $dirs += $OffsiteDir }
    foreach ($dir in $dirs) {
        try {
            if (Test-Path -LiteralPath $dir) {
                Set-Content -LiteralPath (Join-Path $dir $StatusName) -Value $Text -Encoding UTF8
            }
        } catch { }
    }
}

function Show-Notice([string]$Title, [string]$Message) {
    if ($NoNotify) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $text = $Message
        if (-not $text) { $text = '(no details)' }
        if ($text.Length -gt 200) { $text = $text.Substring(0, 200) }
        $icon = New-Object System.Windows.Forms.NotifyIcon
        $icon.Icon = [System.Drawing.SystemIcons]::Warning
        $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
        $icon.BalloonTipTitle = $Title
        $icon.BalloonTipText = $text
        $icon.Visible = $true
        $icon.ShowBalloonTip(20000)
        Start-Sleep -Seconds 20
        $icon.Dispose()
    } catch { }
}

# Runs docker with the given arguments and returns its output lines.
# Throws when docker exits non-zero. Arguments must not contain double quotes:
# Windows PowerShell 5.1 does not escape them for native programs.
function Invoke-Docker([string[]]$ArgList) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = @(& docker @ArgList 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) {
        $detail = (($output -join ' ') -replace '\s+', ' ').Trim()
        if ($detail.Length -gt 300) { $detail = $detail.Substring(0, 300) }
        throw ('docker {0} failed (exit {1}): {2}' -f $ArgList[0], $code, $detail)
    }
    return ,$output
}

function Get-Nightly([string]$Dir, [string]$Pattern) {
    return @(Get-ChildItem -LiteralPath $Dir -File |
        Where-Object { $_.Name -match $Pattern } |
        Sort-Object Name -Descending)
}

function Remove-OldNightly([string]$Dir, [int]$Keep, [string]$Pattern) {
    $files = @(Get-Nightly $Dir $Pattern)
    if ($files.Count -le $Keep) { return 0 }
    $old = @($files[$Keep..($files.Count - 1)])
    foreach ($file in $old) {
        Remove-Item -LiteralPath $file.FullName -Force
        $side = $file.FullName + '.sha256'
        if (Test-Path -LiteralPath $side) { Remove-Item -LiteralPath $side -Force }
    }
    return $old.Count
}

# Copies /tmp/<name> out of a container, deletes it there, writes <name>.sha256
# and copies both to the offsite folder. Every copy is checked by SHA-256.
function Save-FromContainer([string]$From, [string]$Name) {
    $inside = '/tmp/' + $Name
    $target = Join-Path $BackupDir $Name
    $insideHash = ((Invoke-Docker @('exec', $From, 'sha256sum', $inside)) -join ' ').Trim().Split(' ')[0]
    $null = Invoke-Docker @('cp', ($From + ':' + $inside), $target)
    $null = Invoke-Docker @('exec', $From, 'rm', '-f', $inside)
    $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    if ($hash -ne $insideHash) { throw ('SHA-256 differs after docker cp for ' + $Name) }
    $side = $target + '.sha256'
    Set-Content -LiteralPath $side -Value ($hash.ToLower() + '  ' + $Name) -Encoding ASCII
    if ($OffsiteDir) {
        if (-not (Test-Path -LiteralPath $OffsiteDir)) {
            New-Item -ItemType Directory -Path $OffsiteDir | Out-Null
        }
        Copy-Item -LiteralPath $target -Destination $OffsiteDir -Force
        Copy-Item -LiteralPath $side -Destination $OffsiteDir -Force
        $offsiteHash = (Get-FileHash -LiteralPath (Join-Path $OffsiteDir $Name) -Algorithm SHA256).Hash
        if ($offsiteHash -ne $hash) { throw ('SHA-256 differs in the offsite copy of ' + $Name) }
    }
    return $hash
}

# The pictures. No double quotes in the sh command (see Invoke-Docker).
function Save-Uploads([string]$Name) {
    $inside = '/tmp/' + $Name
    try {
        $null = Invoke-Docker @('exec', $FilesContainer, 'tar', '-C', '/app', '-czf', $inside, 'uploads')
        $files = @((Invoke-Docker @('exec', $FilesContainer, 'tar', '-tzf', $inside)) | Where-Object { $_ -notmatch '/$' }).Count
        $null = Save-FromContainer $FilesContainer $Name
    } catch {
        try { $null = Invoke-Docker @('exec', $FilesContainer, 'rm', '-f', $inside) } catch { }
        throw
    }
    $null = Remove-OldNightly $BackupDir $KeepFiles $FilesPattern
    if ($OffsiteDir) { $null = Remove-OldNightly $OffsiteDir $KeepFiles $FilesPattern }
    return ('{0} files, {1} bytes' -f $files, (Get-Item -LiteralPath (Join-Path $BackupDir $Name)).Length)
}

$stamp = Get-UtcStamp 'yyyyMMddTHHmmssZ'
$name = 'inventory_' + $stamp + '_nightly.dump'
$inContainer = '/tmp/' + $name
$localPath = Join-Path $BackupDir $name
$containerCopyMade = $false
$exitCode = 0

try {
    if (-not (Test-Path -LiteralPath $BackupDir)) { throw ('Backup folder not found: ' + $BackupDir) }
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'docker.exe is not on PATH' }

    # Fails when Docker Desktop is not running.
    $null = Invoke-Docker @('version', '--format', '{{.Server.Version}}')
    $running = ((Invoke-Docker @('inspect', '-f', '{{.State.Running}}', $Container)) -join '').Trim()
    if ($running -ne 'true') { throw ('Container ' + $Container + ' is not running') }

    # Previous nightly dump, for the size check below.
    $previous = @(Get-Nightly $BackupDir $NightlyPattern | Select-Object -First 1)

    # 1. Dump inside the container with the container's own credentials.
    #    No double quotes in the sh command (see Invoke-Docker).
    $containerCopyMade = $true
    $null = Invoke-Docker @('exec', $Container, 'sh', '-c', 'pg_dump -Fc -U $POSTGRES_USER -d $POSTGRES_DB -f $1', 'sh', $inContainer)

    # 2. The archive must be readable and hold table data.
    $toc = Invoke-Docker @('exec', $Container, 'pg_restore', '--list', $inContainer)
    $tableData = @($toc | Where-Object { $_ -match ' TABLE DATA ' }).Count
    if ($tableData -lt 1) { throw 'pg_restore --list shows no TABLE DATA entries' }

    # 3. Out of the container and offsite (OneDrive).
    $hash = Save-FromContainer $Container $name
    $containerCopyMade = $false
    $size = (Get-Item -LiteralPath $localPath).Length
    $offsiteNote = 'offsite: not configured'
    $prunedOffsite = 0
    if ($OffsiteDir) {
        $prunedOffsite = Remove-OldNightly $OffsiteDir $KeepOffsite $NightlyPattern
        $offsiteNote = 'offsite: copied'
    }

    # 4. Retention. Only *_nightly.dump files are ever removed.
    $prunedLocal = Remove-OldNightly $BackupDir $KeepLocal $NightlyPattern

    $warning = ''
    if ($previous.Count -gt 0 -and $size -lt ($previous[0].Length / 2)) {
        $warning = (' WARNING: size dropped from {0} to {1} bytes' -f $previous[0].Length, $size)
    }

    $format = 'OK {0} {1} bytes sha256 {2} table-data {3}; {4}; pruned local {5}, offsite {6}{7}'
    $summary = $format -f $name, $size, $hash, $tableData, $offsiteNote, $prunedLocal, $prunedOffsite, $warning
    try {
        $summary += '; pictures: ' + (Save-Uploads ('uploads_' + $stamp + '_nightly.tgz'))
    } catch {
        Write-Log $summary
        throw ('The database is backed up, the pictures are not: ' + $_.Exception.Message)
    }
    Write-Log $summary
    Write-Status (('{0} ' -f (Get-UtcStamp 'yyyy-MM-ddTHH:mm:ssZ')) + $summary)
    if ($warning) { Show-Notice 'IMS backup WARNING' $warning.Trim() }
} catch {
    $exitCode = 1
    $message = $_.Exception.Message
    try { Write-Log ('FAILED ' + $message) } catch { Write-Host ('FAILED ' + $message) }
    Write-Status ('FAILED {0} {1}' -f (Get-UtcStamp 'yyyy-MM-ddTHH:mm:ssZ'), $message)
    Show-Notice 'IMS backup FAILED' $message
} finally {
    # Never leave a copy of prod data inside the container.
    if ($containerCopyMade) {
        try { $null = Invoke-Docker @('exec', $Container, 'rm', '-f', $inContainer) } catch { }
    }
}

exit $exitCode
