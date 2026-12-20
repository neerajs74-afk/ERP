<#
  One-time setup of the ERP on this Windows computer (synthetic test data, dev sign-in).
  Installs what is missing (Git, Node.js, PostgreSQL binaries), creates a private local database,
  loads the schema and the synthetic test company, and installs the app's packages.

  Usage (from the repository folder):   scripts\windows\setup-local.cmd
  Rebuild the database from scratch:     scripts\windows\setup-local.cmd -Reset
#>
param([switch]$Reset)
. (Join-Path $PSScriptRoot 'common.ps1')

Write-Host "ERP local setup  (repository: $RepoRoot)" -ForegroundColor White
if ($RepoRoot -match 'OneDrive') {
  Write-Host "    Note: the repository is inside OneDrive. It works, but syncing node_modules is slow;" -ForegroundColor Yellow
  Write-Host "    a folder such as C:\dev\ERP is better." -ForegroundColor Yellow
}
New-Item -ItemType Directory -Force -Path $LocalRoot -ErrorAction Stop | Out-Null
Start-Transcript -Path (Join-Path $LocalRoot 'setup.log') -Force | Out-Null   # full record of this run, for troubleshooting

# ---------------------------------------------------------------- 1. Node.js 20+
Write-Step 'Checking Node.js'
$node = Get-Command node -ErrorAction SilentlyContinue
$nodeOk = $false
if ($node) { $v = (& node -v) -replace '^v', ''; $nodeOk = ([int]($v.Split('.')[0]) -ge 20) }
if (-not $nodeOk) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Fail 'Node.js 20 or newer is needed. Install the LTS version from https://nodejs.org and run this again.' }
  Write-Host '    Installing Node.js LTS with winget (Windows may ask for permission)...'
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  Update-PathFromRegistry
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js was installed but is not on PATH yet. Close this window, open a new one and run setup again.' }
}
Write-Ok "Node.js $(& node -v)"

# ---------------------------------------------------------------- 2. PostgreSQL binaries
Write-Step 'Checking PostgreSQL'
$bin = Find-PgBin
if (-not $bin -and (Get-Command winget -ErrorAction SilentlyContinue)) {
  # preferred: the official PostgreSQL 16 package; only its programs are used, with a separate private database
  Write-Host '    Installing PostgreSQL 16 with winget (Windows may ask for permission)...'
  winget install -e --id PostgreSQL.PostgreSQL.16 --accept-source-agreements --accept-package-agreements
  $bin = Find-PgBin
  if (-not $bin) { Write-Host '    winget did not provide PostgreSQL; trying a direct download' -ForegroundColor DarkYellow }
}
if (-not $bin) {
  $zip = Join-Path $LocalRoot 'pgsql.zip'
  $urls = @(
    'https://get.enterprisedb.com/postgresql/postgresql-16.16-4-windows-x64-binaries.zip',
    'https://get.enterprisedb.com/postgresql/postgresql-16.16-1-windows-x64-binaries.zip',
    'https://get.enterprisedb.com/postgresql/postgresql-16.11-1-windows-x64-binaries.zip',
    'https://get.enterprisedb.com/postgresql/postgresql-16.8-1-windows-x64-binaries.zip'
  )
  $got = $false
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  foreach ($u in $urls) {
    try {
      Write-Host "    Downloading $u ..."
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -Uri $u -OutFile $zip -UseBasicParsing -ErrorAction Stop
      $got = $true; break
    } catch { Write-Host '    not available, trying the next one' -ForegroundColor DarkYellow }
  }
  if (-not $got) {
    Fail ('Could not download PostgreSQL 16. Download the Windows x86-64 "binaries" zip for version 16 from ' +
          'https://www.enterprisedb.com/download-postgresql-binaries, save it as ' + $zip + ' and run setup again.')
  }
  Write-Host '    Unpacking...'
  Expand-Archive -Path $zip -DestinationPath $LocalRoot -Force -ErrorAction Stop     # creates ERP-local\pgsql
  Remove-Item $zip -Force
  $bin = Find-PgBin
  if (-not $bin) { Fail "PostgreSQL unpacked but pg_ctl.exe was not found under $PgHome" }
}
& (Join-Path $bin 'postgres.exe') -V *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host '    PostgreSQL needs the Microsoft Visual C++ runtime; installing it with winget...'
  winget install -e --id Microsoft.VCRedist.2015+.x64 --accept-source-agreements --accept-package-agreements
  & (Join-Path $bin 'postgres.exe') -V *> $null
  if ($LASTEXITCODE -ne 0) { Fail 'PostgreSQL still does not start. Install "Microsoft Visual C++ Redistributable x64" and run setup again.' }
}
Write-Ok ((& (Join-Path $bin 'postgres.exe') -V) + "  ($bin)")

# ---------------------------------------------------------------- 3. private database cluster
Write-Step 'Preparing the local database'
if ($Reset -and (Test-Path $PgData)) {
  if (Test-PgRunning $bin) { & (Join-Path $bin 'pg_ctl.exe') stop -D $PgData -m fast -w *> $null }
  Remove-Item -Recurse -Force $PgData -ErrorAction Stop
  Write-Ok 'Old local database removed'
}
if (-not (Test-Path (Join-Path $PgData 'PG_VERSION'))) {
  # local only: listens on localhost, no password, synthetic data
  & (Join-Path $bin 'initdb.exe') -D $PgData -U postgres -A trust -E UTF8 --locale=C *> (Join-Path $LocalRoot 'initdb.log')
  if ($LASTEXITCODE -ne 0) { Fail "Creating the database cluster failed. See $LocalRoot\initdb.log" }
  Add-Content -Path (Join-Path $PgData 'postgresql.conf') -Value "`nport = $PgPort`nlisten_addresses = 'localhost'`n"
  Write-Ok "Database cluster created in $PgData"
}
Start-Pg $bin

$files = @(Get-ChildItem (Join-Path $RepoRoot 'db\migrations\*.sql') | Sort-Object Name)
$files += Get-Item (Join-Path $RepoRoot 'db\seed\0001_synthetic_abg.sql')
# fingerprint of the schema and seed files; when the code brings new or changed ones, the test database is rebuilt
$stamp = ($files | ForEach-Object { $_.Name + ':' + (Get-FileHash $_.FullName -Algorithm SHA256).Hash.Substring(0, 12) }) -join ';'
$stampFile = Join-Path $LocalRoot 'db-stamp.txt'
$exists = & (Join-Path $bin 'psql.exe') -h localhost -p $PgPort -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DbName'"
if ($exists -eq '1' -and (-not (Test-Path $stampFile) -or ((Get-Content $stampFile -Raw).Trim() -ne $stamp))) {
  Write-Host '    The code has new database changes; rebuilding the local test database (test data only).' -ForegroundColor Yellow
  Invoke-Psql $bin @('-c', "DROP DATABASE $DbName WITH (FORCE)")
  $exists = ''
}
if ($exists -eq '1') {
  Write-Ok "Database '$DbName' is up to date; kept (use -Reset to rebuild it)"
} else {
  Invoke-Psql $bin @('-c', "CREATE DATABASE $DbName")
  foreach ($f in $files) {
    Write-Host "    loading $($f.Name)"
    Invoke-Psql $bin @('-d', $DbName, '-f', $f.FullName)
  }
  Set-Content -Path $stampFile -Value $stamp
  Write-Ok 'Schema and synthetic test company loaded'
}

# ---------------------------------------------------------------- 4. app packages
foreach ($part in @('api', 'frontend')) {
  Write-Step "Installing $part packages (first time takes a few minutes)"
  Push-Location (Join-Path $RepoRoot $part)
  try { npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { Fail "npm ci failed in $part" } } finally { Pop-Location }
}

Write-Host ''
Stop-Transcript | Out-Null
Write-Host 'Setup complete.' -ForegroundColor Green
Write-Host 'Start the ERP with:  scripts\windows\start-local.cmd' -ForegroundColor Green
