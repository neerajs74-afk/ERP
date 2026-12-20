# Stops the local ERP: closes the API and web windows and stops the database.
. (Join-Path $PSScriptRoot 'common.ps1')
Write-Step 'Stopping the API and web app'
Stop-ErpApps
Write-Ok 'Closed'
$bin = Find-PgBin
if ($bin -and (Test-PgRunning $bin)) {
  & (Join-Path $bin 'pg_ctl.exe') stop -D $PgData -m fast -w *> $null
  Write-Ok 'Database stopped'
}
