#!/usr/bin/env bash
# LiberEther node installer for Ubuntu: VPS, laptop, or Windows through WSL2.
#
#   ./install.sh            install Docker if missing, fill .env, start the node
#   ./install.sh --check    only report what is ready and what is missing
#   ./install.sh --engine   on WSL2: install Docker Engine inside Ubuntu even
#                           when Docker Desktop exists on Windows
#
# Keys can be typed when asked (hidden) or passed as environment variables:
#   NODE_API_KEY=le_node_... GLM_API_KEY=... ./install.sh
# Optional: GLM_API_BASE, GLM_MODEL (any OpenAI-compatible endpoint),
#   NODE_AI_MODE=local|api (asked interactively when missing).
#
# Safe to run again: it keeps an existing .env and only fills what is missing.
set -euo pipefail
cd "$(dirname "$0")"

# Docker's apt packages are Ubuntu-only. A Mac runs the node with Node.js.
if [ "$(uname -s)" = "Darwin" ]; then
  printf '\nThis installer is for Ubuntu (a VPS or Windows through WSL2).\n'
  printf 'On a Mac, run:  bash macos/liberether-node.sh\n\n'
  exit 1
fi

CHECK_ONLY=0
FORCE_ENGINE=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    --engine) FORCE_ENGINE=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 64 ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

is_wsl() { grep -qi microsoft /proc/version 2>/dev/null; }
has_systemd() { [ -d /run/systemd/system ]; }

# `docker` can exist and still be unusable (Docker Desktop leaves a stub in
# WSL distros it is not connected to), so test the daemon, not the binary.
DOCKER=""
detect_docker() {
  if docker info >/dev/null 2>&1; then DOCKER="docker"; return 0; fi
  if [ -n "$SUDO" ] && $SUDO -n docker info >/dev/null 2>&1; then DOCKER="$SUDO docker"; return 0; fi
  return 1
}
docker_desktop_stub() {
  is_wsl || return 1
  command -v docker >/dev/null 2>&1 || return 1
  local output
  # The stub exits non-zero, so capture first (pipefail would hide the match).
  output="$(docker --version 2>&1 || true)"
  printf '%s' "$output" | grep -qi 'could not be found in this WSL'
}

# --- .env helpers (values never printed) -----------------------------------
get_env() { grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' || true; }
set_env() {
  local tmp
  tmp="$(mktemp)"
  K="$1" V="$2" awk '
    BEGIN { key = ENVIRON["K"]; value = ENVIRON["V"]; done = 0 }
    index($0, key "=") == 1 { print key "=" value; done = 1; next }
    { print }
    END { if (!done) print key "=" value }
  ' .env >"$tmp"
  cat "$tmp" >.env
  rm -f "$tmp"
}
valid_node_key() { [[ "$1" =~ ^le_node_[0-9a-f]{64}$ ]]; }

# --- 1. system --------------------------------------------------------------
say "Checking this machine"
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  note "System: ${PRETTY_NAME:-unknown}$(is_wsl && echo ' (Windows WSL2)' || true)"
  case "${ID:-}" in
    ubuntu | debian) ;;
    *) note "Warning: tested on Ubuntu 22.04/24.04 only." ;;
  esac
fi

# --- 2. Docker --------------------------------------------------------------
if detect_docker; then
  note "Docker: ready ($($DOCKER --version 2>/dev/null | head -n 1))"
else
  if docker_desktop_stub && [ "$FORCE_ENGINE" -eq 0 ]; then
    note "Docker: Docker Desktop is installed on Windows but not connected to this Ubuntu."
    note "Fix (choose one):"
    note "  a) Docker Desktop -> Settings -> Resources -> WSL integration ->"
    note "     turn on this Ubuntu -> Apply & restart. Then run this script again."
    note "  b) Install Docker Engine inside Ubuntu instead: './install.sh --engine'"
    note "     (from the Windows helper: add -Engine to the command)."
    exit 2
  fi
  if is_wsl && ! has_systemd; then
    note "Docker: missing, and this WSL2 Ubuntu has systemd turned off (Docker needs it)."
    if [ "$CHECK_ONLY" -eq 1 ]; then exit 2; fi
    say "Turning systemd on in /etc/wsl.conf"
    printf '[boot]\nsystemd=true\n' | $SUDO tee /etc/wsl.conf >/dev/null
    note "Done. Now, in Windows PowerShell, run:  wsl --shutdown"
    note "Then open Ubuntu again and run this script once more."
    exit 2
  fi
  if [ "$CHECK_ONLY" -eq 1 ]; then
    note "Docker: missing (the installer adds it from Docker's official Ubuntu repository)."
  else
    say "Installing Docker (official Ubuntu repository)"
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq ca-certificates curl
    $SUDO install -m 0755 -d /etc/apt/keyrings
    $SUDO curl -fsSL "https://download.docker.com/linux/${ID:-ubuntu}/gpg" -o /etc/apt/keyrings/docker.asc
    $SUDO chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID:-ubuntu} ${VERSION_CODENAME} stable" |
      $SUDO tee /etc/apt/sources.list.d/docker.list >/dev/null
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
    if [ -n "$SUDO" ]; then
      # Lets this user run docker without sudo from the next login on.
      $SUDO usermod -aG docker "$USER" || true
      DOCKER="$SUDO docker"
    else
      DOCKER="docker"
    fi
    $DOCKER info >/dev/null 2>&1 || fail "Docker was installed but is not running. Try: sudo systemctl start docker"
    note "Docker: installed ($($DOCKER --version | head -n 1))"
  fi
fi

if [ -n "$DOCKER" ] && ! $DOCKER compose version >/dev/null 2>&1; then
  fail "'docker compose' is missing. Install the docker-compose-plugin package."
fi

# --- 3. .env ----------------------------------------------------------------
if [ ! -f .env ]; then
  if [ "$CHECK_ONLY" -eq 1 ]; then
    note ".env: missing (the installer creates it from .env.example)."
  else
    cp .env.example .env
    note ".env: created from .env.example"
  fi
fi

if [ -f .env ] && [ "$CHECK_ONLY" -eq 0 ]; then
  chmod 600 .env
  # A checkout made on Windows can carry CRLF line endings.
  sed -i 's/\r$//' .env

  # Storage was removed from the product: an old COMPOSE_FILE line would make
  # compose look for docker-compose.storage.yml, which no longer exists.
  if [ -n "$(get_env COMPOSE_FILE)" ]; then
    set_env COMPOSE_FILE "docker-compose.yml"
  fi

  # Node API key (from /dashboard/operator in LiberWallet; shown only once).
  if [ -n "${NODE_API_KEY:-}" ]; then
    valid_node_key "$NODE_API_KEY" || fail "NODE_API_KEY must look like le_node_ followed by 64 hex characters."
    set_env NODE_API_KEY "$NODE_API_KEY"
    note ".env: node API key saved"
  elif ! valid_node_key "$(get_env NODE_API_KEY)"; then
    [ -t 0 ] || fail "No node API key. Run again as: NODE_API_KEY=le_node_... ./install.sh"
    say "Paste the node API key (LiberWallet -> Nodes -> Register node). It stays hidden."
    read -rsp "    NODE_API_KEY: " typed_key
    echo
    typed_key="$(printf '%s' "$typed_key" | tr -d '[:space:]')"
    valid_node_key "$typed_key" || fail "That is not a node API key (le_node_ followed by 64 hex characters)."
    set_env NODE_API_KEY "$typed_key"
    note ".env: node API key saved"
  fi

  # Where the AI runs. Asked once; NODE_AI_MODE from the environment wins.
  if [ -z "$(get_env NODE_AI_MODE)" ] && [ -t 0 ]; then
    say "Where should the AI models run?"
    note "  1) On this computer (just press Enter) - free: the models run on this"
    note "     machine and the node only announces what it benchmarked as working."
    note "  2) My own API key - works on any PC, even a weak one; you pay the provider."
    read -rp "    Choose 1 or 2 [1]: " ai_choice
    case "$(printf '%s' "$ai_choice" | tr -d '[:space:]')" in
      2) set_env NODE_AI_MODE "api" ;;
      *) set_env NODE_AI_MODE "local" ;;
    esac
  elif [ -z "$(get_env NODE_AI_MODE)" ]; then
    # Non-interactive with no mode: keep the V1 behavior (own API key).
    set_env NODE_AI_MODE "api"
  fi
  AI_MODE="$(get_env NODE_AI_MODE)"

  # The local stack brings its own engines (Ollama, Speaches, LocalAI).
  if [ "$AI_MODE" = "local" ]; then
    COMPOSE_FILES="docker-compose.yml:docker-compose.local.yml"
    if command -v nvidia-smi >/dev/null 2>&1 &&
      $DOCKER info 2>/dev/null | grep -qi 'nvidia'; then
      COMPOSE_FILES="$COMPOSE_FILES:docker-compose.gpu.yml"
      note "NVIDIA GPU detected: the code model will use it."
    else
      note "No NVIDIA GPU for the container: the models run on the CPU. Slow, free, honest."
    fi
    set_env COMPOSE_FILE "$COMPOSE_FILES"
  else
    set_env COMPOSE_FILE "docker-compose.yml"
  fi

  # AI provider key: only needed in api mode. In local mode the compose
  # services carry the models; the key stays unset.
  if [ "$AI_MODE" != "local" ]; then
    if [ -n "${GLM_API_KEY:-}" ]; then
      set_env GLM_API_KEY "$GLM_API_KEY"
      note ".env: AI provider key saved"
    elif [ -z "$(get_env GLM_API_KEY)" ] && [ -t 0 ]; then
      say "Paste the AI provider key for text jobs (hidden). Press Enter to skip for now."
      read -rsp "    GLM_API_KEY: " typed_glm
      echo
      typed_glm="$(printf '%s' "$typed_glm" | tr -d '[:space:]')"
      if [ -n "$typed_glm" ]; then
        set_env GLM_API_KEY "$typed_glm"
        note ".env: AI provider key saved"
      fi
    fi
  fi
  if [ -n "${GLM_API_BASE:-}" ]; then set_env GLM_API_BASE "$GLM_API_BASE"; fi
  if [ -n "${GLM_MODEL:-}" ]; then set_env GLM_MODEL "$GLM_MODEL"; fi
fi

if [ -f .env ]; then
  valid_node_key "$(get_env NODE_API_KEY)" && note "Node API key: set" || note "Node API key: MISSING"
  if [ "$(get_env NODE_AI_MODE)" = "local" ]; then
    note "AI mode: local (the models run on this machine; no paid API key)"
  elif [ -n "$(get_env GLM_API_KEY)" ]; then
    note "AI mode: api, provider key set (text-glm jobs enabled)"
  else
    note "AI mode: api, provider key not set - the node will show Online but cannot run text jobs yet."
  fi
fi

if [ "$CHECK_ONLY" -eq 1 ]; then
  say "Check finished. Nothing was changed."
  exit 0
fi

# --- 4. start ---------------------------------------------------------------
say "Building and starting the node (the first time takes a few minutes)"
$DOCKER compose up -d --build

say "Waiting for the agent to start"
started=0
for _ in $(seq 1 30); do
  if $DOCKER compose logs --no-color agent 2>/dev/null | grep -q 'starting: wallet='; then
    started=1
    break
  fi
  sleep 2
done

$DOCKER compose ps
echo
$DOCKER compose logs --no-color --tail 12 agent || true

if [ "$started" -eq 1 ]; then
  say "The node is running. It shows Online in LiberWallet -> Nodes within 1-2 minutes."
else
  say "The agent did not report a start yet. Read the log lines above."
fi

# --- 5. local mode: measure the machine and show what it runs ---------------
if [ "$AI_MODE" = "local" ]; then
  say "Measuring this machine (the first run also downloads the code model)"
  if $DOCKER compose run --rm --no-deps agent node src/measure.mjs; then
    note "The list above is what this node accepts. It re-measures with:"
    note "    $DOCKER compose run --rm --no-deps agent node src/measure.mjs"
  else
    say "The measurement did not finish. The agent retries by itself after start."
  fi
fi

note "Logs:    $DOCKER compose logs -f agent      (Ctrl+C leaves the logs, the node keeps running)"
note "Stop:    $DOCKER compose down"
note "Update:  copy the new files over this folder, then run ./install.sh again"
if is_wsl; then
  note "Windows: the node runs while WSL2 is running. Keep the PC awake, and"
  note "         'wsl --shutdown' or a restart stops it until Ubuntu is opened again."
fi
