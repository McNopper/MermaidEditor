<#
.SYNOPSIS
    Removes the MermaidEditor file association (.mmd, .mermaid) that
    tools\register-file-association.ps1 created - for the current user only.

.DESCRIPTION
    Only the two extensions that point at MermaidEditor.Diagram are cleared;
    an extension another program owns is left alone. Owner-run, like the
    registration: the app itself never writes the registry.

.EXAMPLE
    .\tools\unregister-file-association.ps1

.EXAMPLE
    .\tools\unregister-file-association.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param()

$ErrorActionPreference = 'Stop'
$ProgId = 'MermaidEditor.Diagram'
$Extensions = '.mmd', '.mermaid'
$cleared = 0

foreach ($ext in $Extensions) {
    $extKey = "HKCU:\Software\Classes\$ext"
    if (-not (Test-Path -Path $extKey)) { continue }
    $current = (Get-ItemProperty -Path $extKey -ErrorAction SilentlyContinue).'(default)'
    if ($current -ne $ProgId) {
        Write-Host "left alone: $ext is owned by '$current'"
        continue
    }
    if ($PSCmdlet.ShouldProcess($extKey, "remove the MermaidEditor handler")) {
        Remove-Item -Path $extKey -Recurse -Force
        $cleared = $cleared + 1
    }
}

$ProgKey = "HKCU:\Software\Classes\$ProgId"
$hadProgId = Test-Path -Path $ProgKey
if ($hadProgId) {
    if ($PSCmdlet.ShouldProcess($ProgKey, "remove '$ProgId'")) {
        Remove-Item -Path $ProgKey -Recurse -Force
    }
}

if ($cleared -eq 0 -and -not $hadProgId) {
    Write-Host 'Nothing to remove: no MermaidEditor file association is registered for this user.'
}
else {
    Write-Host "MermaidEditor file association removed ($cleared extension(s), type '$ProgId')."
}
