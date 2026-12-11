#!/usr/bin/env bash
# Usage: curl -fsSL https://shikidan.com/install.sh | bash [-s -- --demo | --no-start | --dir <folder>]
set -euo pipefail

MIN_BUN=1.2.23
REPO_URL="${SHIKIDAN_REPO:-https://github.com/LynchzDEV/shiki.git}"
PORT="${SKD_PORT:-7777}"
URL="http://127.0.0.1:$PORT"
WINDOWS_GUIDE="https://github.com/LynchzDEV/shiki/blob/main/docs/install-windows.md"

install_dir="${SHIKIDAN_DIR:-$HOME/shiki}"
demo=false
start=true

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  printf 'Usage: curl -fsSL https://shikidan.com/install.sh | bash [-s -- --demo | --no-start | --dir <folder>]\n'
}

parse_args() {
  while (($#)); do
    case "$1" in
      --demo) demo=true ;;
      --no-start) start=false ;;
      --dir)
        [[ $# -ge 2 && -n "$2" ]] || die "--dir needs a folder"
        install_dir="$2"
        shift
        ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; die "unknown option: $1" ;;
    esac
    shift
  done
}

check_platform() {
  case "$(uname -s)" in
    Darwin|Linux) ;;
    *) die "this installer runs on macOS and Linux. On Windows, follow $WINDOWS_GUIDE" ;;
  esac
}

require_tools() {
  if ! command -v git >/dev/null 2>&1; then
    if [[ "$(uname -s)" == Darwin ]]; then
      die "Git is missing. Run: xcode-select --install, then run this command again"
    fi
    die "Git is missing. Install it with your package manager (for example: sudo apt install git), then run this command again"
  fi
  command -v curl >/dev/null 2>&1 || die "curl is missing. Install it, then run this command again"
}

check_install_dir() {
  case "$install_dir" in
    "$HOME"/*) ;;
    *) die "$install_dir is outside your home folder; Shikidan only works with folders under $HOME" ;;
  esac
  if [[ -e $install_dir && ! -d "$install_dir/.git" ]]; then
    die "$install_dir already exists and is not a Shikidan download. Move it away or pick another folder with --dir"
  fi
}

bun_version_ok() {
  command -v bun >/dev/null 2>&1 || return 1
  local current
  current="$(bun --version)"
  [[ "$(printf '%s\n%s\n' "$MIN_BUN" "$current" | sort -V | head -n1)" == "$MIN_BUN" ]]
}

ensure_bun() {
  export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  export PATH="$BUN_INSTALL/bin:$PATH"
  if bun_version_ok; then
    say "Bun $(bun --version) is ready"
    return
  fi
  if command -v bun >/dev/null 2>&1; then
    say "Updating Bun $(bun --version) to $MIN_BUN or newer"
    bun upgrade
  else
    say "Installing Bun, which runs Shikidan"
    curl -fsSL https://bun.sh/install | bash
  fi
  bun_version_ok || die "Bun $MIN_BUN or newer is required (found: $(bun --version 2>/dev/null || echo none))"
}

fetch_shikidan() {
  if [[ -d "$install_dir/.git" ]]; then
    say "Updating Shikidan in $install_dir"
    git -C "$install_dir" pull --ff-only --quiet
  else
    say "Downloading Shikidan into $install_dir"
    git clone --quiet "$REPO_URL" "$install_dir"
  fi
}

install_shikidan() {
  say "Installing Shikidan"
  (cd "$install_dir" && bun install && bun link)
}

is_running() {
  [[ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/health" || true)" == 200 ]]
}

start_shikidan() {
  if is_running; then
    say "Shikidan is already running"
    return
  fi
  local log_dir="${XDG_STATE_HOME:-$HOME/.local/state}/shikidan"
  mkdir -p "$log_dir"
  say "Starting Shikidan (log: $log_dir/server.log)"
  if $demo; then
    (cd "$install_dir" && SKD_FAKE_ENGINES=1 SKD_CONFIG_DIR="$(mktemp -d)" nohup bun start >>"$log_dir/server.log" 2>&1 </dev/null &)
  else
    (cd "$install_dir" && nohup bun start >>"$log_dir/server.log" 2>&1 </dev/null &)
  fi
  local tries
  for ((tries = 0; tries < 120; tries++)); do
    is_running && return
    sleep 0.5
  done
  die "Shikidan did not start. See $log_dir/server.log"
}

open_browser() {
  if [[ "$(uname -s)" == Darwin ]]; then
    open "$URL" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
}

print_next_steps() {
  if $start; then
    printf '\nShikidan is running at %s\n' "$URL"
  else
    printf '\nShikidan is installed in %s\n' "$install_dir"
  fi
  cat <<EOF

Next:
  - Sign in to an AI you already use, for example Claude Code: run  claude  once.
  - Start Shikidan again later with:  cd $install_dir && bun run start
  - Update it by running the install command again.
EOF
}

main() {
  parse_args "$@"
  check_platform
  require_tools
  check_install_dir
  ensure_bun
  fetch_shikidan
  install_shikidan
  if $start; then
    start_shikidan
    open_browser
  fi
  print_next_steps
}

main "$@"
