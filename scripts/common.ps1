# Helpers shared by save.ps1 and install.ps1. ASCII only: Windows PowerShell 5.1
# reads scripts without a BOM in the system code page.

# Herdr's home: the given folder, else $env:HERDR_APP_HOME, else ~/.config/herdr-app.
function Resolve-HerdrHome([string]$HerdrHome) {
  if (-not $HerdrHome) { $HerdrHome = $env:HERDR_APP_HOME }
  if (-not $HerdrHome) { $HerdrHome = Join-Path (Join-Path $HOME ".config") "herdr-app" }
  if (-not (Test-Path -LiteralPath (Join-Path $HerdrHome "installed.json"))) {
    throw "No Herdr home at '$HerdrHome' (installed.json is missing). Install Herdr and start it once first."
  }
  return (Resolve-Path -LiteralPath $HerdrHome).Path
}

# The names Herdr ships (and rewrites on every start), from its installed.json.
function Get-ShippedNames([string]$HerdrHome) {
  $installed = Get-Content -LiteralPath (Join-Path $HerdrHome "installed.json") -Raw | ConvertFrom-Json
  $names = @($installed.PSObject.Properties.Name)
  return [pscustomobject]@{
    Mods    = @($names | Where-Object { $_ -notlike "layout:*" })
    Layouts = @($names | Where-Object { $_ -like "layout:*" } | ForEach-Object { $_.Substring(7) })
  }
}

# Files Herdr writes into mod folders itself; never copied either way.
function Test-Generated([string]$Name) {
  return ($Name -like "*.d.ts" -or $Name -eq "jsconfig.json" -or $Name -eq "node_modules" -or $Name.StartsWith("."))
}

# A mod folder's own files, relative paths with "\" separators, generated files left out.
function Get-ModFiles([string]$Root) {
  if (-not (Test-Path -LiteralPath $Root)) { return @() }
  $root =(Resolve-Path -LiteralPath $Root).Path.TrimEnd("\", "/")
  $files = @()
  foreach ($item in Get-ChildItem -LiteralPath $root -Force) {
    if (Test-Generated $item.Name) { continue }
    if ($item.PSIsContainer) {
      foreach ($sub in Get-ModFiles $item.FullName) { $files += (Join-Path $item.Name $sub) }
    } else {
      $files += $item.Name
    }
  }
  return $files
}

# Copies a mod folder's own files from one place to another.
function Copy-ModTree([string]$From, [string]$To) {
  foreach ($rel in Get-ModFiles $From) {
    $dest = Join-Path $To $rel
    New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null
    Copy-Item -LiteralPath (Join-Path $From $rel) -Destination $dest -Force
  }
}

# True when both files exist and have the same content. Text compares without
# carriage returns, so git's line-ending conversion doesn't count as a change.
function Test-SameFile([string]$A, [string]$B) {
  if (-not (Test-Path -LiteralPath $A) -or -not (Test-Path -LiteralPath $B)) { return $false }
  $binary = @(".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".ttf", ".otf", ".woff", ".woff2", ".mp3", ".wav", ".ogg")
  if ($binary -contains [IO.Path]::GetExtension($A).ToLowerInvariant()) {
    return (Get-FileHash -LiteralPath $A).Hash -eq (Get-FileHash -LiteralPath $B).Hash
  }
  $textA = [IO.File]::ReadAllText($A) -replace "`r", ""
  $textB = [IO.File]::ReadAllText($B) -replace "`r", ""
  return $textA -ceq $textB
}

# herdr-app.exe: on PATH, else where the Windows installer puts it.
function Find-HerdrApp {
  $cmd = Get-Command herdr-app -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  if ($env:LOCALAPPDATA) {
    $exe = Join-Path $env:LOCALAPPDATA "Programs\herdr-app\herdr-app.exe"
    if (Test-Path -LiteralPath $exe) { return $exe }
  }
  return $null
}

# Runs herdr-app and waits for it. Windows marks herdr-app.exe as a GUI program, so
# PowerShell doesn't wait for it or set $LASTEXITCODE unless its output is piped.
function Invoke-HerdrApp([string]$Exe, [string[]]$Arguments) {
  return Invoke-Program $Exe $Arguments
}

# Runs a program, waits for it, and returns its exit code and output (stderr too) as
# text. Under $ErrorActionPreference = "Stop", Windows PowerShell 5.1 would otherwise
# stop at a native program's first stderr line.
function Invoke-Program([string]$Exe, [string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } | Out-String
    return [pscustomobject]@{ Code = $LASTEXITCODE; Output = $out.Trim() }
  } finally {
    $ErrorActionPreference = $previous
  }
}
