#!/usr/bin/env bash
# LiberEther node helper for macOS. No Docker.
#
# From the repository root:
#   bash server/liberether-node/macos/liberether-node.sh
#
# Asks for the node API key and the AI key (typing stays hidden), then starts
# the same worker a VPS node runs. Leave the terminal open. Sleep stops the node.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(uname -s)" != "Darwin" ]; then
  printf 'This helper is for macOS.\n' >&2
  printf 'Ubuntu or a VPS:  ./install.sh\n' >&2
  printf 'Windows:          powershell -ExecutionPolicy Bypass -File windows/liberether-node.ps1\n' >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  printf 'Node.js 22 or newer is required.\nInstall it from https://nodejs.org and run this again.\n' >&2
  exit 1
fi

major="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$major" -lt 22 ]; then
  printf 'Node.js %s is too old. Install Node.js 22 or newer.\n' "$(node -v)" >&2
  exit 1
fi

say() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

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

if [ ! -f .env ]; then
  [ -f .env.example ] || fail ".env.example is missing."
  cp .env.example .env
  note ".env: created from .env.example"
fi
chmod 600 .env

# A checkout made on Windows can carry CRLF. Do not use sed -i (BSD sed differs).
tmp="$(mktemp)"
tr -d '\r' < .env >"$tmp"
cat "$tmp" >.env
rm -f "$tmp"

if [ -n "${NODE_API_KEY:-}" ]; then
  valid_node_key "$NODE_API_KEY" || fail "NODE_API_KEY must look like le_node_ followed by 64 hex characters."
  set_env NODE_API_KEY "$NODE_API_KEY"
  note ".env: node API key saved"
elif ! valid_node_key "$(get_env NODE_API_KEY)"; then
  [ -t 0 ] || fail "No node API key. Run again as: NODE_API_KEY=le_node_... bash macos/liberether-node.sh"
  say "Paste the node API key (LiberWallet -> Nodes -> Register node). It stays hidden."
  read -rsp "    NODE_API_KEY: " typed_key
  echo
  typed_key="$(printf '%s' "$typed_key" | tr -d '[:space:]')"
  valid_node_key "$typed_key" || fail "That is not a node API key (le_node_ followed by 64 hex characters)."
  set_env NODE_API_KEY "$typed_key"
  note ".env: node API key saved"
fi

# Where the AI runs. Same question as install.sh; Enter means local + free.
if [ -z "$(get_env NODE_AI_MODE)" ] && [ -t 0 ]; then
  say "Where should the AI models run?"
  note "  1) On this Mac (just press Enter) - free: the models run on this Mac"
  note "     through Ollama. The node measures the machine and announces what passed."
  note "  2) My own API key - works on any Mac; you pay the provider."
  read -rp "    Choose 1 or 2 [1]: " ai_choice
  case "$(printf '%s' "$ai_choice" | tr -d '[:space:]')" in
    2) set_env NODE_AI_MODE "api" ;;
    *) set_env NODE_AI_MODE "local" ;;
  esac
elif [ -z "$(get_env NODE_AI_MODE)" ]; then
  set_env NODE_AI_MODE "api"
fi
AI_MODE="$(get_env NODE_AI_MODE)"

if [ "$AI_MODE" = "local" ]; then
  if ! command -v ollama >/dev/null 2>&1; then
    fail "Ollama is required for the local mode. Install it with:  brew install ollama  (or from https://ollama.com/download), then run this script again."
  fi
  if ! ollama list >/dev/null 2>&1; then
    note "Starting Ollama (first run may take a moment)..."
    (ollama serve >/dev/null 2>&1 &) || true
    sleep 3
  fi
  ram_gb="$(sysctl -n hw.memsize | awk '{printf "%d", $1 / 1024 / 1024 / 1024}')"
  if [ "$ram_gb" -ge 32 ]; then
    model="qwen2.5-coder:7b"
  elif [ "$ram_gb" -ge 12 ]; then
    model="qwen2.5-coder:3b"
  else
    model="qwen2.5-coder:1.5b"
  fi
  set_env GLM_API_BASE "http://127.0.0.1:11434/v1"
  set_env GLM_MODEL "$model"
  set_env GLM_API_KEY "local"
  say "Downloading the code model ($model). This happens once and can take a while."
  ollama pull "$model"
  say "Measuring this Mac (writes .machine-report.json; the node only announces what passed)."
  node src/measure.mjs || note "Measurement did not finish; the worker retries by itself."
else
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

valid_node_key "$(get_env NODE_API_KEY)" || fail "Node API key is missing."
if [ "$(get_env NODE_AI_MODE)" = "local" ]; then
  note "AI mode: local (models on this Mac through Ollama; no paid API key)"
elif [ -n "$(get_env GLM_API_KEY)" ]; then
  note "AI provider key: set (text-glm jobs enabled)"
else
  note "AI provider key: not set. The node can show Online but cannot run text jobs yet."
fi

say "Starting the node. Leave this terminal open. Closing it, or sleep, stops the node."
exec node worker.mjs
