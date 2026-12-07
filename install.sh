#!/bin/sh
# 2oolkit installer for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/haeminmoon/2oolkit-cli/main/install.sh | sh
#
# What it does, in this order. Nothing needs administrator rights and nothing outside ~/.2oolkit is written,
# except one line in your shell profile and the entry the AI tools keep for 2oolkit.
#
#   1. Finds Node.js 22 or newer. If there is none, downloads the official Node.js program for this machine from
#      nodejs.org into ~/.2oolkit/app, checked against the checksums nodejs.org publishes. Only 2oolkit uses it,
#      and running this script again brings it up to date.
#   2. Downloads the 2oolkit program (one file) from this project's GitHub release and checks it against the
#      checksum published with that release.
#   3. Creates the `2oolkit` command in ~/.2oolkit/bin and puts that folder on your PATH.
#   4. Connects 2oolkit to Claude Code and Codex if they are installed: read-only. Letting the AI trade is a
#      separate step you take yourself (`2oolkit connect --allow-write --yes`).
#
# Settings, as environment variables:
#   TOOLKIT_VERSION       a release tag such as v0.1.0 (default: the latest release)
#   TOOLKIT_INSTALL_DIR   where to install, an absolute path (default: ~/.2oolkit)
#   TOOLKIT_OWN_NODE=1    download Node.js for 2oolkit even if this machine has one
#   TOOLKIT_NO_PATH=1     do not touch the shell profile
#   TOOLKIT_NO_CONNECT=1  do not connect to the AI tools
#
# Run it again to update. To remove: `2oolkit connect --remove --yes`, then delete ~/.2oolkit/app and ~/.2oolkit/bin
# (your keys and settings are in ~/.2oolkit as well — delete the whole folder only if you want those gone too).
set -eu

REPO="haeminmoon/2oolkit-cli"
NODE_LINE="latest-v26.x" # the current LTS line (security fixes until April 2029)
MIN_NODE=22

say() { printf '%s\n' "$*"; }
fail() {
  printf '\n2oolkit was not installed: %s\n' "$*" >&2
  exit 1
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    fail "no sha256sum or shasum command to check the downloads with"
  fi
}

# usage: fetch <url> <file> — https only, redirects included; fails on an HTTP error; never prints the body.
# Plain http is accepted for one case alone: files served from this very machine while trying the script out.
fetch() {
  proto='=https'
  case "$1" in
    http://127.0.0.1:* | http://localhost:*)
      # a port and then the path: not an address that only starts like this machine's (http://127.0.0.1:@elsewhere/)
      port="${1#http://*:}"
      port="${port%%/*}"
      case "$port" in '' | *[!0-9]*) ;; *) proto='=http' ;; esac
      ;;
  esac
  curl --fail --location --silent --show-error --proto "$proto" --proto-redir "$proto" "$1" --output "$2" || fail "could not download $1"
}

node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
node_is_new_enough() { [ "$(node_major "$1")" -ge "$MIN_NODE" ] 2>/dev/null; }

# A path that ends up inside double quotes in the command file and the shell profile must not be able to close the
# quotes or start a substitution there.
safe_for_quotes() {
  case "$1" in
    *'"'* | *'$'* | *'`'* | *'\'*) return 1 ;;
  esac
  [ "$(printf '%s' "$1" | wc -l | tr -d ' ')" = "0" ]
}

main() {
  command -v curl >/dev/null 2>&1 || fail "curl is needed to download the files (install curl and run this again)"

  case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    *) fail "this script is for macOS and Linux; on Windows use install.ps1 in PowerShell" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch="x64" ;;
    arm64 | aarch64) arch="arm64" ;;
    *) fail "unsupported processor: $(uname -m)" ;;
  esac

  root="${TOOLKIT_INSTALL_DIR:-$HOME/.2oolkit}"
  case "$root" in
    /*) ;;
    *) fail "the install folder must be an absolute path, got: $root" ;;
  esac
  safe_for_quotes "$root" || fail "the install folder has a character this script will not write into a command file (\", \$, \` or \\): choose another with TOOLKIT_INSTALL_DIR"

  version="${TOOLKIT_VERSION:-latest}"
  if [ "$version" != "latest" ]; then
    printf '%s' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || fail "TOOLKIT_VERSION must be a release tag such as v0.1.0, got: $version"
  fi

  app="$root/app"
  bin="$root/bin"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"; rm -f "$app/2oolkit.cjs.new" "$bin/2oolkit.new" 2>/dev/null' EXIT
  mkdir -p "$app" "$bin"
  chmod 700 "$root" 2>/dev/null || true

  # ── 1. Node.js ──────────────────────────────────────────────────────────────────────────────────────────────────────
  node=""
  if [ -z "${TOOLKIT_OWN_NODE:-}" ] && command -v node >/dev/null 2>&1 && node_is_new_enough "$(command -v node)" && safe_for_quotes "$(command -v node)"; then
    node="$(command -v node)"
    say "Node.js: using the one on this machine ($("$node" --version), $node)"
  else
    # 2oolkit's own Node.js: installed the first time, and replaced whenever nodejs.org has a newer one of this line.
    fetch "https://nodejs.org/dist/$NODE_LINE/SHASUMS256.txt" "$tmp/node-sums"
    line="$(grep -E "^[0-9a-f]{64}  node-v[0-9]+\.[0-9]+\.[0-9]+-$os-$arch\.tar\.gz\$" "$tmp/node-sums" | head -n 1)"
    [ -n "$line" ] || fail "nodejs.org lists no Node.js for $os-$arch"
    want="${line%% *}"
    file="${line##* }"
    latest="${file#node-}"
    latest="${latest%%-*}"
    if [ -x "$app/node" ] && [ "$("$app/node" --version 2>/dev/null)" = "$latest" ]; then
      say "Node.js: 2oolkit's own is up to date ($latest)"
    else
      say "Node.js: downloading the official $latest for $os-$arch from nodejs.org (for 2oolkit only) ..."
      fetch "https://nodejs.org/dist/$NODE_LINE/$file" "$tmp/node.tar.gz"
      [ "$(sha256_of "$tmp/node.tar.gz")" = "$want" ] || fail "the Node.js download does not match the checksum nodejs.org publishes"
      tar -xzf "$tmp/node.tar.gz" -C "$tmp" "${file%.tar.gz}/bin/node"
      rm -f "$app/node"
      mv -f "$tmp/${file%.tar.gz}/bin/node" "$app/node"
      chmod 755 "$app/node"
      if ! node_is_new_enough "$app/node"; then
        # Say why: on a small server image it is usually one system library the official Node.js needs.
        why="$("$app/node" --version 2>&1 | head -n 1)"
        case "$why" in
          *libatomic*) fail "the downloaded Node.js needs the system library libatomic, which this machine does not have. Install it — Debian/Ubuntu: sudo apt-get install -y libatomic1 · Fedora/RHEL/Amazon Linux: sudo dnf install -y libatomic — and run this again" ;;
          *) fail "the downloaded Node.js does not run on this machine: $why" ;;
        esac
      fi
      say "Node.js: $latest installed in $app"
    fi
    node="$app/node"
  fi

  # ── 2. the 2oolkit program ──────────────────────────────────────────────────────────────────────────────────────────
  if [ "$version" = "latest" ]; then
    base="https://github.com/$REPO/releases/latest/download"
  else
    base="https://github.com/$REPO/releases/download/$version"
  fi
  base="${TOOLKIT_DOWNLOAD_BASE:-$base}" # for trying the script against files that are not released yet
  say "2oolkit: downloading from $base ..."
  # The program is downloaded into its own folder (which only you can write to), checked, tried, and only then put
  # in place of the one that is there.
  rm -f "$app/2oolkit.cjs.new"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS"
  fetch "$base/2oolkit.cjs" "$app/2oolkit.cjs.new"
  want="$(awk '$2 == "2oolkit.cjs" { print $1 }' "$tmp/SHA256SUMS" | head -n 1)"
  printf '%s' "$want" | grep -Eq '^[0-9a-f]{64}$' || fail "the release publishes no checksum for 2oolkit.cjs"
  [ "$(sha256_of "$app/2oolkit.cjs.new")" = "$want" ] || fail "the 2oolkit download does not match the checksum of its release"
  installed="$("$node" "$app/2oolkit.cjs.new" --version 2>/dev/null)" || fail "the downloaded program does not start with $node"
  mv -f "$app/2oolkit.cjs.new" "$app/2oolkit.cjs"
  chmod 644 "$app/2oolkit.cjs"

  # ── 3. the command ──────────────────────────────────────────────────────────────────────────────────────────────────
  rm -f "$bin/2oolkit.new"
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$node" "$app/2oolkit.cjs" > "$bin/2oolkit.new"
  chmod 755 "$bin/2oolkit.new"
  mv -f "$bin/2oolkit.new" "$bin/2oolkit" # replaces what is there (a link included) instead of writing through it
  say "2oolkit $installed installed: $bin/2oolkit"

  on_path="no"
  case ":$PATH:" in *":$bin:"*) on_path="yes" ;; esac
  if [ "$on_path" = "no" ] && [ -z "${TOOLKIT_NO_PATH:-}" ]; then
    # The file the shell already reads. Creating ~/.bash_profile next to an existing ~/.profile would make bash stop
    # reading the latter.
    case "${SHELL:-}" in
      */zsh) profile="$HOME/.zshrc" ;;
      */bash)
        if [ "$os" = "darwin" ]; then
          if [ -f "$HOME/.bash_profile" ]; then
            profile="$HOME/.bash_profile"
          elif [ -f "$HOME/.bash_login" ]; then
            profile="$HOME/.bash_login"
          elif [ -f "$HOME/.profile" ]; then
            profile="$HOME/.profile"
          else
            profile="$HOME/.bash_profile"
          fi
        else
          profile="$HOME/.bashrc"
        fi
        ;;
      *) profile="$HOME/.profile" ;;
    esac
    if [ -f "$profile" ] && grep -F "$bin" "$profile" >/dev/null 2>&1; then
      say "PATH: $profile already has it"
    else
      printf '\n# 2oolkit\nexport PATH="%s:$PATH"\n' "$bin" >> "$profile"
      say "PATH: added $bin to $profile — open a new terminal window to use the 2oolkit command"
    fi
  fi

  # ── 4. the AI tools ─────────────────────────────────────────────────────────────────────────────────────────────────
  if [ -z "${TOOLKIT_NO_CONNECT:-}" ]; then
    say ""
    if "$bin/2oolkit" connect --yes > "$tmp/connect.out" 2> "$tmp/connect.err"; then
      say "Connected to the AI tools on this machine (read-only):"
      sed 's/^/  /' "$tmp/connect.out"
    else
      say "Not connected to an AI tool yet:"
      sed 's/^/  /' "$tmp/connect.err"
      say "  After installing Claude Code or Codex, run: 2oolkit connect --yes"
      say "  Is this a server, with the AI tool on your own computer? Then connect from there, over SSH:"
      say "    claude mcp add 2oolkit-server -- ssh <user>@<this server> $bin/2oolkit mcp"
    fi
  fi

  say ""
  say "Next:"
  if [ "$on_path" = "yes" ]; then
    say "  1. register your exchange keys:  2oolkit setup"
    say "  2. start Claude Code or Codex and ask, for example: \"show my balances\""
  else
    # This script cannot change the window it was started from: the command is known to windows opened after it.
    if [ -z "${TOOLKIT_NO_PATH:-}" ]; then
      say "  1. open a NEW terminal window - this window does not know the 2oolkit command yet"
      say "     (\"command not found: 2oolkit\" means exactly that). To go on in this window instead, paste:"
      say "       export PATH=\"$bin:\$PATH\""
      say "  2. register your exchange keys:  2oolkit setup"
    else
      say "  1. your PATH was left alone: the command is $bin/2oolkit"
      say "  2. register your exchange keys:  $bin/2oolkit setup"
    fi
    say "  3. start Claude Code or Codex and ask, for example: \"show my balances\""
  fi
  say ""
  say "Good to know: orders placed through 2oolkit on Hyperliquid and Pacifica pay a builder fee of 1 bp (0.01%)"
  say "that supports the project. It can be turned off: see \"Builder codes and fees\" in the README,"
  say "https://github.com/$REPO#builder-codes-and-fees"
}

# Everything runs from here, so a download that was cut off mid-way runs nothing.
main "$@"
