# Shared settings for the local Windows scripts. Synthetic test data only; never point these at real data.
# Native tools (initdb, psql, npm) print warnings on stderr; failures are caught through exit codes instead.
$ErrorActionPreference = 'Continue'
$RepoRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LocalRoot = Join-Path $env:LOCALAPPDATA 'ERP-local'          # outside OneDrive on purpose
$PgHome    = Join-Path $LocalRoot 'pgsql'
$PgData    = Join-Path $LocalRoot 'pgdata'
$PgLog     = Join-Path $LocalRoot 'postgres.log'
$PgPort    = 5433
$DbName    = 'erp'
$ApiPort   = 3000

function Write-Step($msg) { Write-Host ''; Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "    $msg" -ForegroundColor Green }
function Fail($msg) {
  Write-Host ''; Write-Host "XX  $msg" -ForegroundColor Red
  Write-Host "    A record of this run is in $LocalRoot\setup.log" -ForegroundColor DarkGray
  try { Stop-Transcript | Out-Null } catch {}
  exit 1
}

function Update-PathFromRegistry {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# PostgreSQL binaries: an installed PostgreSQL 16/17 is used if present, else the portable copy in ERP-local.
function Find-PgBin {
  $candidates = @(
    (Join-Path $PgHome 'bin'),
    "$env:ProgramFiles\PostgreSQL\16\bin",
    "$env:ProgramFiles\PostgreSQL\17\bin"
  )
  foreach ($c in $candidates) { if (Test-Path (Join-Path $c 'pg_ctl.exe')) { return $c } }
  return $null
}

function Test-PgRunning($bin) {
  & (Join-Path $bin 'pg_ctl.exe') status -D $PgData *> $null
  return ($LASTEXITCODE -eq 0)
}

function Test-PgReady($bin) {
  & (Join-Path $bin 'pg_isready.exe') -h localhost -p $PgPort -q *> $null
  return ($LASTEXITCODE -eq 0)
}

function Start-Pg($bin) {
  if ((Test-PgRunning $bin) -and (Test-PgReady $bin)) { Write-Ok "Database already running on port $PgPort"; return }
  # Launched detached: waiting on pg_ctl's output would hang, because the server it starts keeps that output open.
  Start-Process -FilePath (Join-Path $bin 'pg_ctl.exe') -ArgumentList @('start', '-D', "`"$PgData`"", '-l', "`"$PgLog`"") -WindowStyle Hidden | Out-Null
  for ($i = 0; $i -lt 60; $i++) {
    if (Test-PgReady $bin) { Write-Ok "Database running on port $PgPort"; return }
    Start-Sleep -Seconds 1
  }
  Fail "Database did not start within a minute. See $PgLog"
}

function Invoke-Psql($bin, [string[]]$psqlArgs) {
  & (Join-Path $bin 'psql.exe') -h localhost -p $PgPort -U postgres -v ON_ERROR_STOP=1 -q @psqlArgs
  if ($LASTEXITCODE -ne 0) { Fail "psql failed: $($psqlArgs -join ' ')" }
}
