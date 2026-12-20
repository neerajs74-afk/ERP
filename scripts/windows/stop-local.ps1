# Stops the local ERP: closes the API and web windows and stops the database.
. (Join-Path $PSScriptRoot 'common.ps1')
Write-Step 'Stopping the API and web app'
# whatever listens on the API and web ports (node), plus the two console windows by title where Windows shows it
foreach ($port in @($ApiPort, 5173)) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object { & taskkill.exe /PID $_ /T /F *> $null }
}
Get-Process cmd -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like 'ERP API*' -or $_.MainWindowTitle -like 'ERP web*' } |
  ForEach-Object { & taskkill.exe /PID $_.Id /T /F *> $null }
Write-Ok 'Closed'
$bin = Find-PgBin
if ($bin -and (Test-PgRunning $bin)) {
  & (Join-Path $bin 'pg_ctl.exe') stop -D $PgData -m fast -w *> $null
  Write-Ok 'Database stopped'
}
