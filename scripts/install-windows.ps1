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

& (Join-Path $PSScriptRoot "install.ps1") @PSBoundParameters
