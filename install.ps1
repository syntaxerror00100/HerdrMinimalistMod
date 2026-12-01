<#
.SYNOPSIS
  Installs this repo's Herdr mods and layouts on this device.

.DESCRIPTION
  Copies mods/ and layouts/ into Herdr's home (~/.config/herdr-app), mods first
  so the layouts find them. Any file it changes or removes there is backed up
  first to ~/.herdr-mod-backups/<time>/ (outside Herdr's home, so Herdr never
  loads a backup as a mod). A name Herdr itself ships is skipped, because Herdr
  would replace it on its next start. Each mod is then checked with
  `herdr-app check`, and the open window switches to the layout.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1

.EXAMPLE
  .\install.ps1 -Layout minimalist
#>
param(
  # Herdr's home folder. Default: $env:HERDR_APP_HOME, else ~/.config/herdr-app.
  [string]$HerdrHome,
  # Layout to switch to afterwards. Default: minimalist, or the repo's only layout.
  [string]$Layout,
  # Install and check, but don't switch the window's layout.
  [switch]$NoSwitch
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "scripts\common.ps1")

$customHome = $PSBoundParameters.ContainsKey("HerdrHome")
$HerdrHome = Resolve-HerdrHome $HerdrHome
# herdr-app finds the window and home for a custom folder through this variable.
if ($customHome) { $env:HERDR_APP_HOME = $HerdrHome }
$shipped = Get-ShippedNames $HerdrHome
$repo = $PSScriptRoot
$backup = Join-Path (Join-Path $HOME ".herdr-mod-backups") (Get-Date -Format "yyyyMMdd-HHmmss")
$script:backedUp = 0

# Keeps a copy of a file in Herdr's home before it is changed or removed.
function Backup-File([string]$Path) {
  $rel = $Path.Substring($HerdrHome.Length).TrimStart("\", "/")
  $dest = Join-Path $backup $rel
  New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null
  Copy-Item -LiteralPath $Path -Destination $dest -Force
  $script:backedUp++
}

# Makes one file in Herdr's home match the repo's. True when it changed.
function Install-File([string]$From, [string]$To) {
  if (Test-SameFile $From $To) { return $false }
  if (Test-Path -LiteralPath $To) { Backup-File $To }
  New-Item -ItemType Directory -Force (Split-Path $To -Parent) | Out-Null
  Copy-Item -LiteralPath $From -Destination $To -Force
  return $true
}

function Format-Changes([int]$Count) {
  if ($Count) { return "$Count file(s) updated" } else { return "up to date" }
}

# Mods first: a layout that names a missing mod shows an error until it appears.
$mods = @()
foreach ($mod in Get-ChildItem -LiteralPath (Join-Path $repo "mods") -Directory -ErrorAction SilentlyContinue) {
  if ($shipped.Mods -contains $mod.Name) {
    Write-Warning "Skipped mod '$($mod.Name)': Herdr ships a mod with that name and would replace it. Rename the folder, the layout's reference and the mod's own mods/<name>/ paths."
    continue
  }
  $target = Join-Path (Join-Path $HerdrHome "mods") $mod.Name
  $repoFiles = @(Get-ModFiles $mod.FullName)
  $changed = 0
  foreach ($rel in $repoFiles) {
    if (Install-File (Join-Path $mod.FullName $rel) (Join-Path $target $rel)) { $changed++ }
  }
  # Files the repo's version no longer has.
  foreach ($rel in @(Get-ModFiles $target)) {
    if ($repoFiles -notcontains $rel) {
      $path = Join-Path $target $rel
      Backup-File $path
      Remove-Item -LiteralPath $path -Force
      $changed++
    }
  }
  Write-Host ("mod     {0,-20} {1}" -f $mod.Name, (Format-Changes $changed))
  $mods += $mod.Name
}

# Layouts, with their preview pictures.
$layouts = @()
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $repo "layouts") -File -ErrorAction SilentlyContinue) {
  if (@(".json", ".svg", ".png") -notcontains $file.Extension) { continue }
  if ($shipped.Layouts -contains $file.BaseName) {
    Write-Warning "Skipped layout file '$($file.Name)': Herdr ships a layout named '$($file.BaseName)' and would replace it."
    continue
  }
  $changed = Install-File $file.FullName (Join-Path (Join-Path $HerdrHome "layouts") $file.Name)
  if ($file.Extension -eq ".json") {
    Write-Host ("layout  {0,-20} {1}" -f $file.BaseName, (Format-Changes ([int]$changed)))
    $layouts += $file.BaseName
  }
}

if ($script:backedUp) { Write-Host "`nBacked up $($script:backedUp) replaced file(s) to $backup" }

$exe = Find-HerdrApp
if (-not $exe) {
  Write-Warning "herdr-app wasn't found, so the mods weren't checked. Open Herdr and press ctrl-shift-l to switch layouts."
  exit 0
}

Write-Host ""
$failed = 0
foreach ($name in $mods) {
  $r = Invoke-HerdrApp $exe @("check", (Join-Path (Join-Path $HerdrHome "mods") $name))
  if ($r.Code -eq 0) {
    Write-Host "check   $name passed"
  } else {
    Write-Warning "check failed for $name`n$($r.Output)"
    $failed++
  }
}

if (-not $NoSwitch) {
  if (-not $Layout) {
    if ($layouts -contains "minimalist") { $Layout = "minimalist" }
    elseif ($layouts.Count -eq 1) { $Layout = $layouts[0] }
  }
  if ($Layout) {
    $r = Invoke-HerdrApp $exe @("do", "layout.switch", "--name", $Layout)
    if ($r.Code -eq 0) {
      Write-Host "layout  switched to $Layout"
    } else {
      Write-Warning "Couldn't switch to '$Layout' (is Herdr open?). Switch later with ctrl-shift-l.`n$($r.Output)"
    }
  }
}

# Files Herdr couldn't load are reported by the running window.
$r = Invoke-HerdrApp $exe @("status")
if ($r.Code -eq 0) {
  try { $errors = @(($r.Output | ConvertFrom-Json).errors) } catch { $errors = @() }
  if ($errors.Count) {
    Write-Warning ("Herdr reports errors:`n" + ($errors | ConvertTo-Json -Depth 5))
    $failed++
  }
}

if ($failed) { exit 1 }
Write-Host "`nDone."
