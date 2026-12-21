<#
.SYNOPSIS
    Registers MermaidEditor as the handler for .mmd and .mermaid files - for
    the current user only (HKCU, no administrator rights).

.DESCRIPTION
    Owner-run on purpose: the app itself never writes the registry
    (AGENTS.md). After registering, double-clicking a diagram opens it in
    MermaidEditor - in the editor that is already running (its window is
    raised), or in a new one.

.PARAMETER ExePath
    The editor executable to register. Defaults to the gate build
    (src-tauri\target\release\MermaidEditor.exe). Pass the path of the copy
    you keep (for instance C:\bin\MermaidEditor.exe) to register that one.

.EXAMPLE
    .\tools\register-file-association.ps1 -ExePath C:\bin\MermaidEditor.exe

.EXAMPLE
    .\tools\register-file-association.ps1 -WhatIf
    (shows what would be written, writes nothing)
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ExePath = (Join-Path (Split-Path $PSScriptRoot -Parent) 'src-tauri\target\release\MermaidEditor.exe')
)

$ErrorActionPreference = 'Stop'
$ExePath = [System.IO.Path]::GetFullPath($ExePath)
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "MermaidEditor.exe not found: $ExePath (pass -ExePath with the copy you keep)"
}

$ProgId = 'MermaidEditor.Diagram'
$Extensions = '.mmd', '.mermaid'
$ProgKey = "HKCU:\Software\Classes\$ProgId"
$Command = "`"$ExePath`" `"%1`""

foreach ($ext in $Extensions) {
    $extKey = "HKCU:\Software\Classes\$ext"
    if ($PSCmdlet.ShouldProcess($extKey, "open with $ProgId")) {
        New-Item -Path $extKey -Force | Out-Null
        Set-ItemProperty -Path $extKey -Name '(default)' -Value $ProgId
    }
}

if ($PSCmdlet.ShouldProcess($ProgKey, "register '$ProgId' (type name, icon, open command)")) {
    New-Item -Path "$ProgKey\shell\open\command" -Force | Out-Null
    New-Item -Path "$ProgKey\DefaultIcon" -Force | Out-Null
    Set-ItemProperty -Path $ProgKey -Name '(default)' -Value 'Mermaid diagram'
    Set-ItemProperty -Path $ProgKey -Name 'FriendlyTypeName' -Value 'Mermaid diagram'
    Set-ItemProperty -Path "$ProgKey\DefaultIcon" -Name '(default)' -Value "$ExePath,0"
    Set-ItemProperty -Path "$ProgKey\shell\open" -Name '(default)' -Value 'Open in MermaidEditor'
    Set-ItemProperty -Path "$ProgKey\shell\open\command" -Name '(default)' -Value $Command
}

Write-Host "MermaidEditor is the handler for $($Extensions -join ', '):"
Write-Host "  command  $Command"
Write-Host "  scope    the current user (HKCU); undo with tools\unregister-file-association.ps1"
