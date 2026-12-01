<#
.SYNOPSIS
  Copies your own Herdr mods and layouts from this device into this repo.

.DESCRIPTION
  Herdr's shipped mods and layouts are the ones listed in its installed.json;
  everything else under mods/ and layouts/ is yours, and is copied here.
  Each mod replaces its folder in the repo, so deleted or renamed files go too.
  Files Herdr writes itself (*.d.ts, jsconfig.json, hidden files, node_modules)
  are skipped. A mod or layout that is in the repo but no longer in Herdr is
  left alone: delete it from the repo by hand if you mean to.

.EXAMPLE
  .\save.ps1
  git add -A; git commit -m "Update mods"; git push
#>
param(
  # Herdr's home folder. Default: $env:HERDR_APP_HOME, else ~/.config/herdr-app.
  [string]$HerdrHome
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "scripts\common.ps1")

$HerdrHome = Resolve-HerdrHome $HerdrHome
$shipped = Get-ShippedNames $HerdrHome
$repo = $PSScriptRoot

$saved = 0

# Mods: every folder Herdr didn't ship.
$repoMods = Join-Path $repo "mods"
New-Item -ItemType Directory -Force $repoMods | Out-Null
foreach ($mod in Get-ChildItem -LiteralPath (Join-Path $HerdrHome "mods") -Directory) {
  if ($shipped.Mods -contains $mod.Name -or (Test-Generated $mod.Name)) { continue }
  $dest = Join-Path $repoMods $mod.Name
  if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
  Copy-ModTree $mod.FullName $dest
  Write-Host "mod     $($mod.Name)"
  $saved++
}

# Layouts: every layouts/<name>.json Herdr didn't ship, with its preview picture if any.
$repoLayouts = Join-Path $repo "layouts"
New-Item -ItemType Directory -Force $repoLayouts | Out-Null
foreach ($layout in Get-ChildItem -LiteralPath (Join-Path $HerdrHome "layouts") -File -Filter "*.json") {
  if ($shipped.Layouts -contains $layout.BaseName) { continue }
  Copy-Item -LiteralPath $layout.FullName -Destination (Join-Path $repoLayouts $layout.Name) -Force
  foreach ($ext in ".svg", ".png") {
    $preview = Join-Path $layout.DirectoryName ($layout.BaseName + $ext)
    if (Test-Path -LiteralPath $preview) { Copy-Item -LiteralPath $preview -Destination $repoLayouts -Force }
  }
  Write-Host "layout  $($layout.BaseName)"
  $saved++
}

Write-Host ""
Write-Host "Saved $saved item(s) from $HerdrHome. Review with 'git status', then commit and push."
