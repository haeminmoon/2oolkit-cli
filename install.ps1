# 2oolkit installer for Windows (PowerShell).
#
#   irm https://raw.githubusercontent.com/haeminmoon/2oolkit-cli/main/install.ps1 | iex
#
# What it does, in this order. Nothing needs administrator rights and nothing outside %USERPROFILE%\.2oolkit is
# written, except your own PATH setting and the entry the AI tools keep for 2oolkit.
#
#   1. Finds Node.js 22 or newer. If there is none, downloads the official node.exe from nodejs.org into
#      %USERPROFILE%\.2oolkit\app, checked against the checksums nodejs.org publishes. Only 2oolkit uses it,
#      and running this script again brings it up to date.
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
  $nodeLine = 'latest-v26.x' # the current LTS line (security fixes until April 2029)
  $minNode = 22

  function Say([string]$text) { Write-Host $text }
  function Fail([string]$text) { throw "2oolkit was not installed: $text" }
  # https only, redirects included. Plain http is accepted for one case alone: files served from this very machine
  # while trying the script out.
  function Fetch([string]$url, [string]$file) {
    if ($url -notmatch '^https://' -and $url -notmatch '^http://(127\.0\.0\.1|localhost):[0-9]+/') { Fail "refusing to download over an address that is not https: $url" }
    try { Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing -MaximumRedirection 5 } catch { Fail "could not download $url ($($_.Exception.Message))" }
  }
  function Sha256([string]$file) { (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant() }
  function NewEnough([string]$exe) {
    # No quotes inside the expression: Windows PowerShell drops them on the way to a program.
    try { return ([int]((& $exe -p 'process.versions.node' 2>$null) -split '\.')[0] -ge $minNode) } catch { return $false }
  }

  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { Fail "unsupported processor: $($env:PROCESSOR_ARCHITECTURE)" } }
  $root = if ($env:TOOLKIT_INSTALL_DIR) { $env:TOOLKIT_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.2oolkit' }
  # a relative folder would go onto the PATH as it is, and be looked up from wherever a command runs
  if ($root -notmatch '^([A-Za-z]:\\|\\\\)') { Fail "the install folder must be an absolute path, got: $root" }
  $app = Join-Path $root 'app'
  $bin = Join-Path $root 'bin'
  $version = if ($env:TOOLKIT_VERSION) { $env:TOOLKIT_VERSION } else { 'latest' }
  if ($version -ne 'latest' -and $version -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$') { Fail "TOOLKIT_VERSION must be a release tag such as v0.1.0, got: $version" }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("2oolkit-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $app, $bin, $tmp | Out-Null
  $incoming = Join-Path $app '2oolkit.cjs.new'

  try {
    # -- 1. Node.js ----------------------------------------------------------------------------------------------------
    $ownNode = Join-Path $app 'node.exe'
    $systemNode = if (-not $env:TOOLKIT_OWN_NODE) { (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source } else { $null }
    if ($systemNode -and (NewEnough $systemNode)) {
      $node = $systemNode
      Say "Node.js: using the one on this machine ($(& $node --version), $node)"
    } else {
      # 2oolkit's own Node.js: installed the first time, and replaced whenever nodejs.org has a newer one of this line.
      $sums = Join-Path $tmp 'node-sums.txt'
      Fetch "https://nodejs.org/dist/$nodeLine/SHASUMS256.txt" $sums
      $lines = Get-Content -LiteralPath $sums
      $line = $lines | Where-Object { $_ -match "^[0-9a-f]{64}\s+win-$arch/node\.exe$" } | Select-Object -First 1
      $named = $lines | Where-Object { $_ -match "^[0-9a-f]{64}\s+node-(v[0-9]+\.[0-9]+\.[0-9]+)-win-$arch\.zip$" } | Select-Object -First 1
      if (-not $line -or -not $named) { Fail "nodejs.org lists no node.exe for win-$arch" }
      $latest = [regex]::Match($named, 'node-(v[0-9]+\.[0-9]+\.[0-9]+)-').Groups[1].Value
      $have = if (Test-Path -LiteralPath $ownNode) { try { & $ownNode --version 2>$null } catch { '' } } else { '' }
      if ($have -eq $latest) {
        Say "Node.js: 2oolkit's own is up to date ($latest)"
      } else {
        Say "Node.js: downloading the official $latest for win-$arch from nodejs.org (for 2oolkit only) ..."
        $want = ($line -split '\s+')[0]
        $download = Join-Path $tmp 'node.exe'
        Fetch "https://nodejs.org/dist/$nodeLine/win-$arch/node.exe" $download
        if ((Sha256 $download) -ne $want) { Fail 'the Node.js download does not match the checksum nodejs.org publishes' }
        Move-Item -Force -LiteralPath $download -Destination $ownNode
        if (-not (NewEnough $ownNode)) {
          # Say why, with what the program itself reports.
          $why = try { (& $ownNode --version 2>&1 | Select-Object -First 1) } catch { $_.Exception.Message }
          Fail "the downloaded Node.js does not run on this machine: $why"
        }
        Say "Node.js: $latest installed in $app"
      }
      $node = $ownNode
    }

    # -- 2. the 2oolkit program ------------------------------------------------------------------------------------------
    $base = if ($version -eq 'latest') { "https://github.com/$repo/releases/latest/download" } else { "https://github.com/$repo/releases/download/$version" }
    if ($env:TOOLKIT_DOWNLOAD_BASE) { $base = $env:TOOLKIT_DOWNLOAD_BASE } # for trying the script against files that are not released yet
    Say "2oolkit: downloading from $base ..."
    # The program is downloaded into its own folder (which only you can write to), checked, tried, and only then put
    # in place of the one that is there.
    $sumsFile = Join-Path $tmp 'SHA256SUMS'
    Remove-Item -Force -LiteralPath $incoming -ErrorAction SilentlyContinue
    Fetch "$base/SHA256SUMS" $sumsFile
    Fetch "$base/2oolkit.cjs" $incoming
    $entry = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match '^[0-9a-f]{64}\s+2oolkit\.cjs$' } | Select-Object -First 1
    if (-not $entry) { Fail 'the release publishes no checksum for 2oolkit.cjs' }
    if ((Sha256 $incoming) -ne ($entry -split '\s+')[0]) { Fail 'the 2oolkit download does not match the checksum of its release' }
    $installed = & $node $incoming --version 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $installed) { Fail "the downloaded program does not start with $node" }
    Move-Item -Force -LiteralPath $incoming -Destination (Join-Path $app '2oolkit.cjs')

    # -- 3. the command --------------------------------------------------------------------------------------------------
    # The command file names its neighbours relative to itself, so a profile folder with non-English letters is no problem.
    $runner = if ($node -eq $ownNode) { '"%~dp0..\app\node.exe"' } else { 'node' }
    $command = Join-Path $bin '2oolkit.cmd'
    # NoDefaultCurrentDirectoryInExePath: cmd would otherwise run a "node" found in the current folder before the PATH.
    [IO.File]::WriteAllText($command, "@echo off`r`nset `"NoDefaultCurrentDirectoryInExePath=1`"`r`n$runner `"%~dp0..\app\2oolkit.cjs`" %*`r`n", [Text.Encoding]::ASCII)
    Say "2oolkit $installed installed: $command"

    if (-not $env:TOOLKIT_NO_PATH) {
      # The PATH of your account, read and written in the form it is stored in: entries such as %JAVA_HOME%\bin stay
      # as they are instead of being frozen to what they expand to today.
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
      $stored = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $parts = @($stored -split ';' | Where-Object { $_ })
      if ($parts -notcontains $bin) {
        $kind = if ($stored) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
        $key.SetValue('Path', (($parts + $bin) -join ';'), $kind)
        # tell running programs that the environment changed, so a new PowerShell window sees the new PATH
        [Environment]::SetEnvironmentVariable('TOOLKIT_PATH_CHANGED', '1', 'User')
        [Environment]::SetEnvironmentVariable('TOOLKIT_PATH_CHANGED', $null, 'User')
        Say "PATH: added $bin - open a new PowerShell window to use the 2oolkit command"
      }
      $key.Close()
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
        Say '  Is this a server, with the AI tool on your own computer? Then connect from there, over SSH:'
        Say "    claude mcp add 2oolkit-server -- ssh <user>@<this server> `"$command`" mcp"
      }
    }

    Say ''
    Say 'Next:'
    Say '  1. in a window that was open before this, the 2oolkit command is known only after you open it again'
    Say '  2. register your exchange keys:  2oolkit setup'
    Say '  3. start Claude Code or Codex and ask, for example: "show my balances"'
    Say ''
    Say 'Good to know: orders placed through 2oolkit on Hyperliquid and Pacifica pay a builder fee of 1 bp (0.01%)'
    Say 'that supports the project. It can be turned off: see "Builder codes and fees" in the README,'
    Say "https://github.com/$repo#builder-codes-and-fees"
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    Remove-Item -Force -LiteralPath $incoming -ErrorAction SilentlyContinue
  }
}

# Everything runs from here, so a download that was cut off mid-way runs nothing.
Install-2oolkit
