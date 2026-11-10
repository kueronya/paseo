#requires -Version 5.1
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if ([IntPtr]::Size -ne 8 -or $env:OS -ne 'Windows_NT') { throw 'Build this experiment with 64-bit Windows PowerShell or PowerShell on Windows.' }
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$output = Join-Path $repo 'artifacts/windows-btrfs-workspaces'
$null = New-Item -ItemType Directory -Path $output -Force
$source = Join-Path $PSScriptRoot 'NamespaceLauncher.cs'
$manifest = Join-Path $PSScriptRoot 'NamespaceLauncher.manifest'
$executable = Join-Path $output 'NamespaceLauncher.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The .NET Framework x64 C# compiler is required.' }
& $compiler /nologo /target:exe /platform:x64 /optimize+ /r:System.Web.Extensions.dll ('/win32manifest:' + $manifest) ('/out:' + $executable) $source
if ($LASTEXITCODE -ne 0) { throw 'Namespace launcher compilation failed.' }
$report = [ordered]@{
    schema = 1
    kind = 'paseo-windows-namespace-experiment-build'
    architecture = 'x64'
    sourceSha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
    manifestSha256 = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant()
    executableSha256 = (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant()
    compiler = $compiler
    executable = $executable
}
$report | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'build.json')
$report | ConvertTo-Json
