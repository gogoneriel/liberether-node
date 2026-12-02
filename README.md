# liberether-node

The LiberEther node agent. This public mirror comes from the private
Liberview repository (`server/liberether-node`) via `npm run node-repo:sync`.

Install on Ubuntu, a VPS, or Windows through WSL2:

```bash
curl -fsSL https://wallet.liberether.com/install | bash
```

Register your node first at https://wallet.liberether.com/dashboard/operator
(Nodes). The installer asks where the AI should run: on this machine (free,
models run locally) or with your own API key.

# liberether-node

LiberEther V1 node agent: runs on each operator's Ubuntu machine (Docker) and turns it into a LiberEther node — AI compute.

## What it does

1. **Heartbeat** every 30s → LiberWallet `/api/nodes/heartbeat` (uptime, memory).
2. **Claim poll** every 5s → `/api/nodes/jobs/claim`; runs the oldest queued job matching this node's capabilities.
3. **Execute** via providers (`text-glm` and `voice` today; `local-llm` later) and **post the result** → the wallet pays the task points. The agent never touches money.
4. **Earn points**: 10 points per online UTC day (20 of 24 hours with heartbeats) times a 1.0–3.0 multiplier from an online-day streak and finished-vs-failed jobs, plus 1 point per compute unit of every finished task (granted the moment the result is accepted, capped at 500 task points per UTC day). Points land in the same balance the rank badge uses. There is no dollar catalog and no 80/20 ledger: future payouts come from the LiberEther games revenue share (50% to operators, 50% LETH buyback-burn).

All traffic is outbound HTTPS with the node API key, so the machine needs no open port at all.

## Quick start (local dev, no Docker)

```bash
cd server/liberether-node
npm install
cp .env.example .env   # fill WALLET_API_URL + NODE_API_KEY (+ GLM_API_KEY)
npm start
```

The `NODE_API_KEY` comes from LiberWallet → **/dashboard/operator → Registrar node** (shown once).

## Production (Ubuntu VPS or laptop)

```bash
./install.sh            # installs Docker if missing, fills .env (asks for the keys, hidden), starts the node
./install.sh --check    # only reports what is ready and what is missing
docker compose logs -f agent
```

This starts the agent only, which is all a text node needs. See [`docs/liberether-node-vps.md`](../../docs/liberether-node-vps.md) in the repo root for the full Ubuntu walkthrough.

## Windows (WSL2)

From a PowerShell window in the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File server\liberether-node\windows\liberether-node.ps1
```

It checks WSL2 + Ubuntu, copies this folder into `~/liberether-node` inside Ubuntu and runs `install.sh` there. Other actions: `-Action check | logs | status | stop`, `-Engine` to install Docker Engine inside Ubuntu when Docker Desktop is not connected to it. The node stops when the PC sleeps or WSL2 shuts down, so use a VPS for a node that must stay online.

## Mac

From the repository root, with Node.js 22 or newer:

```bash
bash server/liberether-node/macos/liberether-node.sh
```

It creates `.env` when needed, asks for the node API key and the AI key (typing stays hidden), and starts the same worker. There is no Docker step. Leave the terminal open. Sleep stops the node. `install.sh` refuses to run on macOS and points here, because that installer uses Ubuntu's `apt`.

## Run from Cursor (one command)

A laptop or Cursor session can run the same agent without Docker:

```bash
npm run libernode:worker
```

It loads this folder's `.env` (never printing values) and starts the same
agent with the same node API key: same queue, same jobs, same points. Get the
key at `/dashboard/operator → Registrar node` (shown once) and put it in
`server/liberether-node/.env` — see `.cursor/skills/le-node-worker/SKILL.md`
for the full walkthrough and the rules (your own keys only, never anyone
else's, never the production or VPS keys).

## Voice capability (Cesar turns)

`voice` jobs are Cesar push-to-talk turns while the owner's community switch
is on: transcribe the turn, write the reply with your model key, speak it.

- Requires `GLM_*` **plus** your own speech keys, either ElevenLabs
  (`ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`) or any OpenAI-style speech
  server (`VOICE_SPEECH_BASE_URL`, `VOICE_SPEECH_API_KEY`,
  `VOICE_SPEECH_VOICE`) — self-hosted open-source servers work.
- The node only advertises `voice` when the model key, a speech engine and a
  transcription engine are all configured. Text jobs never require them.
- Turns carry no wallet or portfolio data and are wiped after delivery.
  Your machine briefly sees the plain audio and text of each turn it serves.

## Adding a capability

1. Add a provider in `src/providers.mjs`.
2. List the kind in `NODE_CAPABILITIES` (and price it in the wallet's `src/lib/liberether/jobKinds.ts` so jobs can be submitted).
3. No protocol change — the claim RPC matches `kind = any(capabilities)`.

Future capabilities already reserved: `local-llm` (Ollama on GPU machines), `voice` (the caesar-chat sidecar migrating onto nodes), `image`.

## Game-code capability

A node with a `GLM_API_KEY` also announces `game-code`: it turns a Pain-agent
brief (plus repo context) into Godot 4 files for the liber-mmo game. The
provider (`src/gameCode.mjs`) validates everything the model returns — allowed
paths (`scripts/`, `scenes/`, `docs/design/`, `assets/`), allowed extensions,
size caps and forbidden calls — before the result leaves this machine. The
2-unit task points are granted only when the Pain agent accepts the result;
the wallet, the Pain and the game repo's CI all re-check the same gates.

## Tests

```bash
npm test
```
