# 2oolkit installer for Windows (PowerShell).
#
#   irm https://raw.githubusercontent.com/haeminmoon/2oolkit-cli/main/install.ps1 | iex
#
# What it does, in this order. Nothing needs administrator rights and nothing outside %USERPROFILE%\.2oolkit is
# written, except your own PATH setting and the entry the AI tools keep for 2oolkit.
#
#   1. Finds Node.js 20 or newer. If there is none, downloads the official node.exe from nodejs.org into
#      %USERPROFILE%\.2oolkit\app, checked against the checksums nodejs.org publishes. Only 2oolkit uses it.
#   2. Downloads the 2oolkit program (one file) from this project's GitHub release and checks it against the
#      checksum published with that release.
#   3. Creates the `2oolkit` command in %USERPROFILE%\.2oolkit\bin and puts that folder on your PATH.
#   4. Connects 2oolkit to Claude Code and Codex if they are installed: read-only. Letting the AI trade is a
#      separate step you take yourself (`2oolkit connect --allow-write --yes`).
#
# Settings, as environment variables:
#   TOOLKIT_VERSION       a release tag such as v0.1.0 (default: the latest release)
#   TOOLKIT_INSTALL_DIR   where to install (default: %USERPROFILE%\.2oolkit)
#   TOOLKIT_OWN_NODE=1    download Node.js for 2oolkit even if this machine has one
#   TOOLKIT_NO_PATH=1     do not touch the PATH setting
#   TOOLKIT_NO_CONNECT=1  do not connect to the AI tools
#
# Run it again to update. To remove: `2oolkit connect --remove --yes`, then delete the app and bin folders in
# %USERPROFILE%\.2oolkit (your keys and settings are in that folder as well).

function Install-2oolkit {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes Windows PowerShell downloads many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = 'haeminmoon/2oolkit-cli'
  $nodeLine = 'latest-v22.x'

  function Say([string]$text) { Write-Host $text }
  function Fail([string]$text) { throw "2oolkit was not installed: $text" }
  function Fetch([string]$url, [string]$file) {
    try { Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing } catch { Fail "could not download $url ($($_.Exception.Message))" }
  }
  function Sha256([string]$file) { (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() }
  function NewEnough([string]$exe) {
    # No quotes inside the expression: Windows PowerShell drops them on the way to a program.
    try { return ([int]((& $exe -p 'process.versions.node' 2>$null) -split '\.')[0] -ge 20) } catch { return $false }
  }

  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { Fail "unsupported processor: $($env:PROCESSOR_ARCHITECTURE)" } }
  $root = if ($env:TOOLKIT_INSTALL_DIR) { $env:TOOLKIT_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.2oolkit' }
  $app = Join-Path $root 'app'
  $bin = Join-Path $root 'bin'
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("2oolkit-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $app, $bin, $tmp | Out-Null

  try {
    # -- 1. Node.js ----------------------------------------------------------------------------------------------------
    $ownNode = Join-Path $app 'node.exe'
    $systemNode = if (-not $env:TOOLKIT_OWN_NODE) { (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source } else { $null }
    if ($systemNode -and (NewEnough $systemNode)) {
      $node = $systemNode
      Say "Node.js: using the one on this machine ($(& $node --version), $node)"
    } elseif (-not $env:TOOLKIT_OWN_NODE -and (Test-Path -LiteralPath $ownNode) -and (NewEnough $ownNode)) {
      $node = $ownNode
      Say "Node.js: using the one installed for 2oolkit earlier ($(& $node --version))"
    } else {
      Say "Node.js: downloading the official program for win-$arch from nodejs.org (for 2oolkit only) ..."
      $sums = Join-Path $tmp 'node-sums.txt'
      Fetch "https://nodejs.org/dist/$nodeLine/SHASUMS256.txt" $sums
      $line = Get-Content -LiteralPath $sums | Where-Object { $_ -match "^[0-9a-f]{64}\s+win-$arch/node\.exe$" } | Select-Object -First 1
      if (-not $line) { Fail "nodejs.org lists no node.exe for win-$arch" }
      $want = ($line -split '\s+')[0]
      $download = Join-Path $tmp 'node.exe'
      Fetch "https://nodejs.org/dist/$nodeLine/win-$arch/node.exe" $download
      if ((Sha256 $download) -ne $want) { Fail 'the Node.js download does not match the checksum nodejs.org publishes' }
      Move-Item -Force -LiteralPath $download -Destination $ownNode
      $node = $ownNode
      if (-not (NewEnough $node)) { Fail 'the downloaded Node.js does not run on this machine' }
      Say "Node.js: $(& $node --version) installed in $app"
    }

    # -- 2. the 2oolkit program ------------------------------------------------------------------------------------------
    $version = if ($env:TOOLKIT_VERSION) { $env:TOOLKIT_VERSION } else { 'latest' }
    $base = if ($version -eq 'latest') { "https://github.com/$repo/releases/latest/download" } else { "https://github.com/$repo/releases/download/$version" }
    if ($env:TOOLKIT_DOWNLOAD_BASE) { $base = $env:TOOLKIT_DOWNLOAD_BASE } # for trying the script against files that are not released yet
    Say "2oolkit: downloading from $base ..."
    $sumsFile = Join-Path $tmp 'SHA256SUMS'
    $program = Join-Path $tmp '2oolkit.cjs'
    Fetch "$base/SHA256SUMS" $sumsFile
    Fetch "$base/2oolkit.cjs" $program
    $entry = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match '^[0-9a-f]{64}\s+2oolkit\.cjs$' } | Select-Object -First 1
    if (-not $entry) { Fail 'the release publishes no checksum for 2oolkit.cjs' }
    if ((Sha256 $program) -ne ($entry -split '\s+')[0]) { Fail 'the 2oolkit download does not match the checksum of its release' }
    $installed = & $node $program --version 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $installed) { Fail "the downloaded program does not start with $node" }
    Move-Item -Force -LiteralPath $program -Destination (Join-Path $app '2oolkit.cjs')

    # -- 3. the command --------------------------------------------------------------------------------------------------
    # The command file names its neighbours relative to itself, so a profile folder with non-English letters is no problem.
    $runner = if ($node -eq $ownNode) { '"%~dp0..\app\node.exe"' } else { 'node' }
    $command = Join-Path $bin '2oolkit.cmd'
    # NoDefaultCurrentDirectoryInExePath: cmd would otherwise run a "node" found in the current folder before the PATH.
    [IO.File]::WriteAllText($command, "@echo off`r`nset `"NoDefaultCurrentDirectoryInExePath=1`"`r`n$runner `"%~dp0..\app\2oolkit.cjs`" %*`r`n", [Text.Encoding]::ASCII)
    Say "2oolkit $installed installed: $command"

    if (-not $env:TOOLKIT_NO_PATH) {
      $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
      $parts = @($userPath -split ';' | Where-Object { $_ })
      if ($parts -notcontains $bin) {
        [Environment]::SetEnvironmentVariable('Path', (($parts + $bin) -join ';'), 'User')
        Say "PATH: added $bin - open a new PowerShell window to use the 2oolkit command"
      }
      if (@($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }
    }

    # -- 4. the AI tools -------------------------------------------------------------------------------------------------
    if (-not $env:TOOLKIT_NO_CONNECT) {
      Say ''
      $previous = $ErrorActionPreference
      $ErrorActionPreference = 'Continue' # what the command writes to its error stream is shown, not thrown
      $connect = & $command connect --yes 2>&1 | ForEach-Object { "$_" }
      $connected = ($LASTEXITCODE -eq 0)
      $ErrorActionPreference = $previous
      if ($connected) {
        Say 'Connected to the AI tools on this machine (read-only):'
        $connect | ForEach-Object { Say "  $_" }
      } else {
        Say 'Not connected to an AI tool yet:'
        $connect | ForEach-Object { Say "  $_" }
        Say '  After installing Claude Code or Codex, run: 2oolkit connect --yes'
      }
    }

    Say ''
    Say 'Next:'
    Say '  1. open a new PowerShell window'
    Say '  2. register your exchange keys:  2oolkit setup'
    Say '  3. start Claude Code or Codex and ask, for example: "show my balances"'
    Say ''
    Say 'Good to know: orders placed through 2oolkit on Hyperliquid and Pacifica pay a builder fee of 1 bp (0.01%)'
    Say 'that supports the project. It can be turned off: see "Builder codes and fees" in the README,'
    Say "https://github.com/$repo#builder-codes-and-fees"
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
  }
}

# Everything runs from here, so a download that was cut off mid-way runs nothing.
Install-2oolkit
