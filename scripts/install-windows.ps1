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

function Remove-Autostart {
    if (Test-Path $runKey) {
        $item = Get-ItemProperty -Path $runKey -Name $runValue -ErrorAction SilentlyContinue
        if ($null -ne $item -and $item.$runValue -eq "`"$installedExe`" run") {
            Remove-ItemProperty -Path $runKey -Name $runValue
        }
    }
}

function Stop-InstalledProcess {
    $processes = Get-Process -Name "device-mcp" -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe }
    if ($processes) {
        Write-Host "Stopping running device-mcp..."
        $processes | Stop-Process -Force
        $processes | Wait-Process -Timeout 10
    }
}

if ($Uninstall) {
    Stop-InstalledProcess
    Remove-Autostart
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
    Stop-InstalledProcess
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    Copy-Item -LiteralPath $sourceExe -Destination $installedExe -Force
    Copy-Item -LiteralPath $sourceWasm -Destination $installedWasm -Force
    Unblock-File -LiteralPath $installedExe, $installedWasm

    if (-not $NoPath) {
        Add-ToUserPath -Dir $InstallDir
        Write-Host "Added $InstallDir to user PATH (open a new terminal to use device-mcp)"
    }

    $wantAutostart = $false
    if ($Autostart) {
        $wantAutostart = $true
    } elseif (-not $NoAutostart) {
        $answer = Read-Host "Start device-mcp automatically at Windows sign-in? [y/N]"
        if ($answer -match '^(?i:y|yes)$') {
            $wantAutostart = $true
        }
    }
    if ($wantAutostart) {
        if (-not (Test-Path $runKey)) {
            New-Item -Path $runKey -Force | Out-Null
        }
        Set-ItemProperty -Path $runKey -Name $runValue -Value "`"$installedExe`" run"
        Write-Host "Autostart enabled (current user, runs at sign-in)"
    } else {
        Remove-Autostart
    }

    Write-Host "Installed device-mcp $actualVersion to $InstallDir"
    Write-Host "Open a new terminal and run: device-mcp run"
} finally {
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}
