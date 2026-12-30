[CmdletBinding()]
param(
    [string]$Version = "latest",
    [string]$ArchiveDir = "",
    [string]$InstallDir = "",
    [switch]$Autostart,
    [switch]$NoAutostart,
    [switch]$NoPath,
    [switch]$NoModifyPath,
    [switch]$NonInteractive,
    [switch]$Uninstall,
    [switch]$PurgeConfig
)

& {
$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") {
    throw "This installer requires Windows."
}
if ($Autostart -and $NoAutostart) {
    throw "Choose either -Autostart or -NoAutostart."
}
$repo = "Jounaidayoub/device-mcp"
$originalWorkingDirectory = (Get-Location).Path
$archiveName = "device-mcp-windows-x64.zip"
$binaryName = "device-mcp-windows-x64.exe"
$exeName = "device-mcp.exe"
$wasmName = "photon_rs_bg.wasm"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runValue = "device-mcp"

if (-not $InstallDir) {
    $InstallDir = Join-Path $env:LOCALAPPDATA "Programs\device-mcp"
}
$InstallDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InstallDir).TrimEnd('\', '/')
if (-not [IO.Path]::GetDirectoryName($InstallDir)) {
    throw "Choose a per-user installation directory."
}
$installedExe = Join-Path $InstallDir $exeName
$installedWasm = Join-Path $InstallDir $wasmName
$pathMarker = Join-Path $InstallDir ".device-mcp-path-managed"
$configDir = Join-Path $env:APPDATA "device-mcp"

function Add-ToUserPath {
    param([string]$Dir)
    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($current) {
        $parts = @($current -split ';' | Where-Object { $_ })
    }
    $normalized = $Dir.TrimEnd('\').ToLowerInvariant()
    $exists = @($parts | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $normalized }).Count -gt 0
    if (-not $exists) {
        [Environment]::SetEnvironmentVariable("Path", ((@($parts) + $Dir) -join ';'), "User")
    }
    if (@($env:Path -split ';' | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $normalized }).Count -eq 0) {
        $env:Path = "$Dir;$env:Path"
    }
    return -not $exists
}

function Remove-FromUserPath {
    param([string]$Dir)
    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $current) {
        return
    }
    $normalized = $Dir.TrimEnd('\').ToLowerInvariant()
    $removed = $false
    $kept = @()
    foreach ($part in @($current -split ';')) {
        if (-not $removed -and $part.TrimEnd('\').ToLowerInvariant() -eq $normalized) {
            $removed = $true
        } else {
            $kept += $part
        }
    }
    if (-not $removed) {
        return
    }
    [Environment]::SetEnvironmentVariable("Path", ($kept -join ';'), "User")
}

function Get-LegacyAutostart {
    if (-not (Test-Path $runKey)) { return $null }
    $item = Get-ItemProperty -Path $runKey -Name $runValue -ErrorAction SilentlyContinue
    if ($null -ne $item) { return $item.$runValue }
}

function Test-LegacyAutostart {
    param([string]$Value)
    if ($Value -notmatch '^\s*(?:"([^"]+)"|([^"]+?))\s+run\s*$') { return $false }
    $path = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
    return $path -ieq $installedExe
}

function Remove-LegacyAutostart {
    if (Test-LegacyAutostart -Value (Get-LegacyAutostart)) {
        Remove-ItemProperty -Path $runKey -Name $runValue
    }
}

function Test-DaemonCli {
    param([string]$Executable)
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return $false }
    $priorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        & $Executable autostart --help *> $null
        return $LASTEXITCODE -eq 0
    } finally {
        $ErrorActionPreference = $priorPreference
    }
}

function Get-InstalledStatus {
    $status = & $installedExe status
    if ($LASTEXITCODE -ne 0) {
        throw "Could not check the installed device daemon."
    }
    return ($status | ConvertFrom-Json)
}

function Invoke-InstalledCli {
    param([string[]]$Arguments)
    & $installedExe @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "device-mcp $($Arguments -join ' ') failed with exit code $LASTEXITCODE."
    }
}

function Stop-InstalledProcess {
    if (Test-DaemonCli -Executable $installedExe) {
        Invoke-InstalledCli -Arguments @("stop")
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $running = Get-Process -Name "device-mcp" -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe }
        if (-not $running) { return }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Close all device-mcp commands and stop any legacy foreground 'device-mcp run' process before continuing."
}

function Set-InstalledAutostart {
    param([bool]$Enabled, [switch]$KeepPreference)
    $prior = Get-LegacyAutostart
    if ($Enabled -and $null -ne $prior -and -not (Test-LegacyAutostart -Value $prior)) {
        throw "A different device-mcp Run entry exists. Disable that installation's login startup before enabling this one."
    }
    Remove-LegacyAutostart
    try {
        if ($Enabled) {
            Push-Location -LiteralPath $HOME
            try {
                Invoke-InstalledCli -Arguments @("autostart", "enable")
            } finally {
                Pop-Location
            }
        } else {
            $arguments = @("autostart", "disable")
            if ($KeepPreference -and ((& $installedExe autostart --help) -match '--keep-preference')) {
                $arguments += "--keep-preference"
            }
            Invoke-InstalledCli -Arguments $arguments
        }
    } catch {
        if ((Test-LegacyAutostart -Value $prior) -and $null -eq (Get-LegacyAutostart)) {
            Set-ItemProperty -Path $runKey -Name $runValue -Value $prior
        }
        throw
    }
}

function Assert-InstallTarget {
    param([string]$Path, [bool]$Directory)
    $existing = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($null -ne $existing -and
        ($existing.PSIsContainer -ne $Directory -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw "Unexpected file type at $Path."
    }
}

$lockPath = "$InstallDir.install-lock"
Assert-InstallTarget -Path $lockPath -Directory $false
New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($InstallDir)) -Force | Out-Null
try {
    $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
} catch {
    throw "Could not lock $InstallDir. Close any other Device MCP installer and retry: $_"
}
try {
Assert-InstallTarget -Path $InstallDir -Directory $true
Assert-InstallTarget -Path $installedExe -Directory $false
Assert-InstallTarget -Path $installedWasm -Directory $false
Assert-InstallTarget -Path $pathMarker -Directory $false
if ($Uninstall) {
    if (Test-DaemonCli -Executable $installedExe) {
        Set-InstalledAutostart -Enabled $false -KeepPreference
    } else {
        Write-Warning "Could not check Task Scheduler using the installed CLI. If autostart was enabled, restore the executable and run 'device-mcp autostart disable'."
    }
    Remove-LegacyAutostart
    Stop-InstalledProcess
    $pathIsManaged = $false
    if (Test-Path -LiteralPath $pathMarker -PathType Leaf) {
        $markerContents = Get-Content -LiteralPath $pathMarker -Raw -ErrorAction SilentlyContinue
        $pathIsManaged = $null -ne $markerContents -and $markerContents.Trim() -eq "managed"
    }
    if (-not $NoModifyPath -and -not $NoPath -and $pathIsManaged) {
        Remove-FromUserPath -Dir $InstallDir
        Remove-Item -LiteralPath $pathMarker -Force
    }
    foreach ($file in @($installedExe, $installedWasm)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) {
            Remove-Item -LiteralPath $file -Force
        }
    }
    if ((Test-Path -LiteralPath $InstallDir -PathType Container) -and !(Get-ChildItem -LiteralPath $InstallDir -Force)) {
        Remove-Item -LiteralPath $InstallDir
    }
    if ($PurgeConfig -and (Test-Path $configDir)) {
        Remove-Item -LiteralPath $configDir -Recurse -Force
    }
    Write-Host "Removed device-mcp from $InstallDir"
    Write-Host "If this device was not revoked first, revoke it from the gateway dashboard."
    return
}

$architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($architecture -ne "AMD64") {
    throw "This release supports Windows x64."
}
$versionPattern = '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$'
if ($Version -eq "latest") {
    $base = "https://github.com/$repo/releases/latest/download"
} else {
    $requestedVersion = $Version -creplace '^v', ''
    if ($requestedVersion -cnotmatch $versionPattern) {
        throw "Expected a version such as v0.1.0 or latest."
    }
    $base = "https://github.com/$repo/releases/download/v$requestedVersion"
}

function Get-ReleaseFile {
    param([string]$Name)
    $destination = Join-Path $tempDir $Name
    if ($ArchiveDir) {
        Copy-Item -LiteralPath (Join-Path $ArchiveDir $Name) -Destination $destination
    } else {
        try {
            Invoke-WebRequest -Uri "$base/$Name" -OutFile $destination -UseBasicParsing
        } catch {
            throw "Could not download $Name. If releases aren't public, use -ArchiveDir with local release files: $_"
        }
    }
}

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ("device-mcp-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
$keepBackups = $false
$previousProtocol = [Net.ServicePointManager]::SecurityProtocol

try {
    if (-not $ArchiveDir -and $PSVersionTable.PSEdition -eq "Desktop") {
        [Net.ServicePointManager]::SecurityProtocol = $previousProtocol -bor [Net.SecurityProtocolType]::Tls12
    }
    Get-ReleaseFile -Name "SHA256SUMS.txt"
    $sums = @(Get-Content -LiteralPath (Join-Path $tempDir "SHA256SUMS.txt"))
    $asset = $archiveName
    if ($ArchiveDir) {
        if (-not (Test-Path -LiteralPath (Join-Path $ArchiveDir $archiveName) -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $ArchiveDir $binaryName) -PathType Leaf)) {
            $asset = $binaryName
        }
    } elseif (-not ($sums -match ("\s+\*?" + [regex]::Escape($archiveName) + '$'))) {
        $asset = $binaryName
    }
    $lines = @($sums -match ("\s+\*?" + [regex]::Escape($asset) + '$'))
    if ($lines.Count -ne 1 -or $lines[0] -notmatch '^[0-9a-f]{64}\s+') {
        throw "Missing, duplicate, or invalid checksum for $asset."
    }
    Get-ReleaseFile -Name $asset
    $assetPath = Join-Path $tempDir $asset
    if ((Get-FileHash -LiteralPath $assetPath -Algorithm SHA256).Hash -ne $lines[0].Substring(0, 64)) {
        throw "Incorrect checksum for $asset."
    }

    $extractDir = Join-Path $tempDir "extract"
    New-Item -ItemType Directory -Path $extractDir | Out-Null
    $sourceExe = Join-Path $extractDir $exeName
    $sourceWasm = Join-Path $extractDir $wasmName
    if ($asset -eq $archiveName) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($assetPath)
        try {
            foreach ($entry in $zip.Entries) {
                if ($entry.FullName -cnotin @($exeName, $wasmName) -or $entry.Length -eq 0) {
                    throw "Unexpected contents in $asset."
                }
                $destination = Join-Path $extractDir $entry.FullName
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $false)
            }
        } finally {
            $zip.Dispose()
        }
        if (-not (Test-Path -LiteralPath $sourceExe -PathType Leaf)) {
            throw "Archive did not contain $exeName."
        }
    } else {
        Move-Item -LiteralPath $assetPath -Destination $sourceExe
    }
    Get-ChildItem -LiteralPath $extractDir -File | Unblock-File

    $versionOutput = @(& $sourceExe --version)
    $actualVersion = ($versionOutput -join "`n").Trim()
    if ($LASTEXITCODE -ne 0 -or $actualVersion -cnotmatch $versionPattern -or ($Version -ne "latest" -and $actualVersion -cne $requestedVersion)) {
        throw "Packaged device-mcp failed its version check."
    }
    $daemonCli = Test-DaemonCli -Executable $sourceExe
    $legacyAutostart = Test-LegacyAutostart -Value (Get-LegacyAutostart)
    if (-not $daemonCli -and $Autostart) {
        throw "This archive predates daemon autostart. Choose a daemon-capable release with -Autostart."
    }
    $previousDaemonCli = Test-DaemonCli -Executable $installedExe
    if (-not $daemonCli -and $previousDaemonCli) {
        throw "This archive predates daemon autostart. Uninstall the installed daemon version before downgrading."
    }
    $updating = Test-Path -LiteralPath $installedExe -PathType Leaf
    $wasRunning = $previousDaemonCli -and (Get-InstalledStatus).running
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $backups = @{}
    foreach ($destination in @($installedExe, $installedWasm)) {
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $backup = Join-Path $tempDir ([IO.Path]::GetFileName($destination))
            Copy-Item -LiteralPath $destination -Destination $backup
            $backups[$destination] = $backup
        }
    }
    if ($updating) {
        Stop-InstalledProcess
    }
    $attempted = @()
    try {
        $attempted += $installedExe
        Copy-Item -LiteralPath $sourceExe -Destination $installedExe -Force
        $attempted += $installedWasm
        if (Test-Path -LiteralPath $sourceWasm -PathType Leaf) {
            Copy-Item -LiteralPath $sourceWasm -Destination $installedWasm -Force
        } elseif (Test-Path -LiteralPath $installedWasm -PathType Leaf) {
            Remove-Item -LiteralPath $installedWasm -Force
        }
    } catch {
        foreach ($destination in $attempted) {
            try {
                if ($backups.ContainsKey($destination)) {
                    Copy-Item -LiteralPath $backups[$destination] -Destination $destination -Force
                } elseif (Test-Path -LiteralPath $destination -PathType Leaf) {
                    Remove-Item -LiteralPath $destination -Force
                }
            } catch {
                $keepBackups = $true
                Write-Warning "Could not restore $destination. Any backed-up files remain in $tempDir."
            }
        }
        throw
    }

    try {
        if ($daemonCli) {
            if ($NoAutostart) {
                Set-InstalledAutostart -Enabled $false
            } elseif ($Autostart -or $legacyAutostart) {
                Set-InstalledAutostart -Enabled $true
            }
        } elseif ($NoAutostart) {
            Remove-LegacyAutostart
        }
    } catch {
        throw "The executable and WASM were installed at $InstallDir, but login startup setup did not complete: $_"
    }

    $pathUpdated = $false
    if (-not $NoPath -and -not $NoModifyPath) {
        try {
            $addedToPath = Add-ToUserPath -Dir $InstallDir
            if ($addedToPath -and -not (Test-Path -LiteralPath $pathMarker)) {
                try {
                    Set-Content -LiteralPath $pathMarker -Value "managed" -NoNewline -Encoding ascii
                } catch {
                    Write-Warning "Could not record ownership of the PATH entry. Remove $InstallDir from user PATH manually if you later uninstall."
                }
            }
            $pathUpdated = $true
            if ($addedToPath) { Write-Host "Added $InstallDir to user PATH." }
            else { Write-Host "User PATH already includes $InstallDir." }
        } catch {
            Write-Warning "Could not update user PATH: $_"
        }
    }
    Write-Host "Installed device-mcp $actualVersion to $InstallDir"
    $next = "connect"
    if (-not $daemonCli) {
        $next = "run"
    } elseif ($wasRunning) {
        $next = "start"
    } elseif ($updating) {
        $next = "status"
    }
    if ($wasRunning) {
        try {
            Push-Location -LiteralPath $originalWorkingDirectory
            Invoke-InstalledCli -Arguments @("start")
            $next = "status"
        } catch {
            Write-Warning "The previously running daemon could not be resumed. Start it from your usual working directory. $_"
        } finally {
            Pop-Location
        }
    }
    if ($NoPath -or $NoModifyPath) {
        Write-Host "Next: & '$($installedExe.Replace("'", "''"))' $next"
    } else {
        Write-Host "Next: device-mcp $next"
    }
    $interactive = -not $NonInteractive -and -not $env:CI -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected -and $Host.UI -and $Host.UI.RawUI
    if (-not $updating -and $interactive) {
        $answer = Read-Host "Connect this device now? [Y/n]"
        if ($answer -match '^\s*(?:y|yes)?\s*$') {
            Push-Location -LiteralPath $originalWorkingDirectory
            try {
                if ($NoAutostart) { Invoke-InstalledCli -Arguments @("connect", "--no-autostart") }
                else { Invoke-InstalledCli -Arguments @("connect") }
            } finally {
                Pop-Location
            }
        } else {
            Write-Host "Installed. Connect later with: & '$($installedExe.Replace("'", "''"))' connect"
        }
    } elseif ($NoModifyPath -or (-not $pathUpdated -and -not $NoPath)) {
        Write-Host "For this PowerShell session: `$env:Path = '$($InstallDir.Replace("'", "''"));' + `$env:Path"
    } elseif ($NoPath) {
        Write-Host "Use the installed executable directly: & '$($installedExe.Replace("'", "''"))'"
    }
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $previousProtocol
    if (-not $keepBackups) {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
} finally {
    $lock.Dispose()
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}
}
