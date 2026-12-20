<#
  Starts the local ERP: database, API (dev sign-in, synthetic data) and the web app, then opens the browser.
  Usage: scripts\windows\start-local.cmd        Stop: scripts\windows\stop-local.cmd (or close the two windows)
#>
. (Join-Path $PSScriptRoot 'common.ps1')
$bin = Find-PgBin
if (-not $bin -or -not (Test-Path (Join-Path $PgData 'PG_VERSION'))) { Fail 'The one-time setup has not finished. Run scripts\windows\setup-local.cmd; if it stops with a red message, send that window (or setup.log) to Claude.' }

Write-Step 'Preparing'
Stop-ErpApps          # an ERP left running from before would block the ports
foreach ($part in @('api', 'frontend')) { Install-Packages $part }

Write-Step 'Starting the database'
Start-Pg $bin

Write-Step 'Starting the API and the web app (two new windows)'
$apiDir = Join-Path $RepoRoot 'api'
$webDir = Join-Path $RepoRoot 'frontend'
$apiCmd = "title ERP API & set DATABASE_URL=postgres://erp_app@localhost:$PgPort/$DbName& set AUTH_MODE=dev& set ERP_LOCAL_DEV=1& set MAIL_PROVIDER=log& set PORT=$ApiPort& set NODE_ENV=development& set APP_BASE_URL=http://localhost:5173& npm run dev:watch"
Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', $apiCmd -WorkingDirectory $apiDir
Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', 'title ERP web & npm run dev -- --port 5173 --strictPort' -WorkingDirectory $webDir

Write-Host '    waiting for the API...'
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -Uri "http://localhost:$ApiPort/api/v1/auth/mode" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop | Out-Null; $ready = $true; break } catch { Start-Sleep -Seconds 1 }
}
if (-not $ready) { Fail 'The API did not answer within a minute; look at the "ERP API" window for the error.' }
Write-Host '    waiting for the web app...'
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  try { Invoke-WebRequest -Uri 'http://localhost:5173' -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop | Out-Null; $ready = $true; break } catch { Start-Sleep -Seconds 1 }
}
if (-not $ready) { Fail 'The web app did not answer within 90 seconds; look at the "ERP web" window for the error.' }
Start-Process 'http://localhost:5173'
Write-Host ''
Write-Host 'ERP is running at http://localhost:5173  (dev sign-in: pick a test user)' -ForegroundColor Green
Write-Host 'Stop it with scripts\windows\stop-local.cmd' -ForegroundColor Green
