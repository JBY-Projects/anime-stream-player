$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$python = Join-Path $projectRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Install requirements in .venv first.' }
Set-Location -LiteralPath $projectRoot
New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot 'instance') | Out-Null
while ($true) {
    if (Get-NetTCPConnection -LocalPort 8094 -State Listen -ErrorAction SilentlyContinue) { exit }
    Start-Process -FilePath $python -ArgumentList ('"' + (Join-Path $projectRoot 'serve.py') + '"') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $projectRoot 'instance/server.stdout.log') -RedirectStandardError (Join-Path $projectRoot 'instance/server.log') -Wait
    Start-Sleep -Seconds 5
}
