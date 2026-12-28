[CmdletBinding()]
param(
    [string]$Version = "latest",
    [string]$ArchiveDir = "",
    [string]$InstallDir = "",
    [switch]$Autostart,
    [switch]$NoAutostart,
    [switch]$NoPath,
    [switch]$Uninstall,
    [switch]$PurgeConfig
)

$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") {
    throw "This installer requires Windows."
}
if ($Autostart -and $NoAutostart) {
    throw "Choose either -Autostart or -NoAutostart."
}
$repo = "Jounaidayoub/device-mcp"
$asset = "device-mcp-windows-x64.zip"
$exeName = "device-mcp.exe"
$wasmName = "photon_rs_bg.wasm"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runValue = "device-mcp"

if (-not $InstallDir) {
    $InstallDir = Join-Path $env:LOCALAPPDATA "Programs\device-mcp"
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$installedExe = Join-Path $InstallDir $exeName
$installedWasm = Join-Path $InstallDir $wasmName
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
}

function Remove-FromUserPath {
    param([string]$Dir)
    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $current) {
        return
    }
    $normalized = $Dir.TrimEnd('\').ToLowerInvariant()
    $parts = @($current -split ';')
    $kept = @($parts | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -ne $normalized })
    if ($kept.Count -eq $parts.Count) {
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
    param([bool]$Enabled)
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
            Invoke-InstalledCli -Arguments @("autostart", "disable")
        }
    } catch {
        if ((Test-LegacyAutostart -Value $prior) -and $null -eq (Get-LegacyAutostart)) {
            Set-ItemProperty -Path $runKey -Name $runValue -Value $prior
        }
        throw
    }
}

if ($Uninstall) {
    if (Test-DaemonCli -Executable $installedExe) {
        Set-InstalledAutostart -Enabled $false
    } else {
        Write-Warning "Could not check Task Scheduler using the installed CLI. If autostart was enabled, restore the executable and run 'device-mcp autostart disable'."
    }
    Remove-LegacyAutostart
    Stop-InstalledProcess
    Remove-FromUserPath -Dir $InstallDir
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
    exit 0
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if ($Version -eq "latest") {
    $base = "https://github.com/$repo/releases/latest/download"
} else {
    if ($Version -cnotmatch '^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$') {
        throw "Expected a version such as v0.1.0 or latest."
    }
    $tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
    $base = "https://github.com/$repo/releases/download/$tag"
}

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ("device-mcp-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
$keepBackups = $false

try {
    $zipPath = Join-Path $tempDir $asset
    $sumsPath = Join-Path $tempDir "SHA256SUMS.txt"
    if ($ArchiveDir) {
        Copy-Item -LiteralPath (Join-Path $ArchiveDir $asset) -Destination $zipPath
        Copy-Item -LiteralPath (Join-Path $ArchiveDir "SHA256SUMS.txt") -Destination $sumsPath
    } else {
        Write-Host "Downloading $base/$asset"
        Invoke-WebRequest -Uri "$base/$asset" -OutFile $zipPath -UseBasicParsing
        Invoke-WebRequest -Uri "$base/SHA256SUMS.txt" -OutFile $sumsPath -UseBasicParsing
    }
    $archiveHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
    $lines = @(Get-Content -LiteralPath $sumsPath | Where-Object { $_ -match ("^[0-9a-f]{64}\s+\*?" + [regex]::Escape($asset) + "$") })
    if ($lines.Count -ne 1 -or $archiveHash -ne $lines[0].Substring(0, 64)) {
        throw "Missing, duplicate, or incorrect checksum for $asset"
    }
    Write-Host "Checksum verified"

    $extractDir = Join-Path $tempDir "extract"
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
    $sourceExe = Join-Path $extractDir $exeName
    $sourceWasm = Join-Path $extractDir $wasmName
    if (-not (Test-Path -LiteralPath $sourceExe -PathType Leaf)) {
        throw "Archive did not contain $exeName"
    }
    if (-not (Test-Path -LiteralPath $sourceWasm -PathType Leaf)) {
        throw "Archive did not contain $wasmName"
    }

    $versionOutput = @(& $sourceExe --version)
    $actualVersion = ($versionOutput -join "`n").Trim()
    if ($LASTEXITCODE -ne 0 -or $versionOutput.Count -ne 1 -or -not $actualVersion -or ($Version -ne "latest" -and "v$actualVersion" -cne $tag)) {
        throw "Packaged device-mcp failed its version check."
    }
    $daemonCli = Test-DaemonCli -Executable $sourceExe
    $legacyAutostart = Test-LegacyAutostart -Value (Get-LegacyAutostart)
    if (-not $daemonCli -and $Autostart) {
        throw "This archive predates daemon autostart. Choose a daemon-capable release with -Autostart."
    }
    if (-not $daemonCli -and (Test-DaemonCli -Executable $installedExe)) {
        throw "This archive predates daemon autostart. Uninstall the installed daemon version before downgrading."
    }
    Stop-InstalledProcess
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $backups = @{}
    foreach ($destination in @($installedExe, $installedWasm)) {
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $backup = Join-Path $tempDir ([IO.Path]::GetFileName($destination))
            Copy-Item -LiteralPath $destination -Destination $backup
            $backups[$destination] = $backup
        }
    }
    $attempted = @()
    try {
        $attempted += $installedExe
        Copy-Item -LiteralPath $sourceExe -Destination $installedExe -Force
        $attempted += $installedWasm
        Copy-Item -LiteralPath $sourceWasm -Destination $installedWasm -Force
        Unblock-File -LiteralPath $installedExe, $installedWasm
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
        if (-not $NoPath) {
            Add-ToUserPath -Dir $InstallDir
            Write-Host "Added $InstallDir to user PATH (open a new terminal to use device-mcp)"
        }
    } catch {
        throw "The executable and WASM were installed at $InstallDir, but login startup or PATH setup did not complete: $_"
    }

    Write-Host "Installed device-mcp $actualVersion to $InstallDir"
    if ($daemonCli) {
        Write-Host "Open a new terminal and run: device-mcp connect"
    } else {
        Write-Host "Open a new terminal and run: device-mcp run"
    }
} finally {
    if (-not $keepBackups) {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
