<#
  First-time install of the ERP on a Windows computer: gets Git if missing, downloads the code
  into C:\dev\ERP (branch phase0-ledger-core) and runs the local setup.
  Run by double-clicking install-erp.cmd. GitHub will ask you to sign in if the repository is private.
#>
param([string]$Target = 'C:\dev\ERP', [string]$Branch = 'phase0-ledger-core')
$ErrorActionPreference = 'Continue'
function Update-PathFromRegistry { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') }

Write-Host "Installing the ERP into $Target" -ForegroundColor White
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host 'Install Git from https://git-scm.com and run this again.' -ForegroundColor Red; exit 1 }
  Write-Host '==> Installing Git with winget (Windows may ask for permission)...' -ForegroundColor Cyan
  winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements
  Update-PathFromRegistry
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host 'Git installed; close this window and run install-erp.cmd again.' -ForegroundColor Yellow; exit 1 }
}

if (Test-Path (Join-Path $Target '.git')) {
  Write-Host '==> Code already there; fetching the latest' -ForegroundColor Cyan
  git -C $Target fetch origin
  git -C $Target checkout $Branch
  git -C $Target pull --ff-only origin $Branch
} else {
  Write-Host '==> Downloading the code (sign in to GitHub if asked)' -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path (Split-Path $Target) | Out-Null
  git clone --branch $Branch https://github.com/neerajs74-afk/ERP.git $Target
  if ($LASTEXITCODE -ne 0) { Write-Host 'Download failed. Check the GitHub sign-in and try again.' -ForegroundColor Red; exit 1 }
}

& (Join-Path $Target 'scripts\windows\setup-local.ps1')
