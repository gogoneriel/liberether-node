/**
 * Machine measurement for the local AI mode.
 *
 * Reads what this machine has (cores, RAM, disk, GPU), picks a code model
 * that fits, and runs one short benchmark per job kind (text, game-code,
 * voice, image). Only the kinds that pass within their time budget are
 * announced as capabilities. The report is printed, saved next to the .env
 * as .machine-report.json, and sent with the heartbeat so the operator
 * dashboard can show what each node runs.
 *
 * No secrets are printed: engine URLs are service names inside the
 * compose network, keys are the placeholder 'local'.
 */

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import os from 'node:os';

const execFileAsync = promisify(execFile);

/** One compute unit = 10 reference CPU seconds; budgets are wall-clock. */
const BUDGETS = {
  text: 120_000,
  'game-code': 300_000,
  voice: 240_000,
  image: 600_000,
};

export const REPORT_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '.machine-report.json');

/** Code models by machine class, biggest that fits. */
export function pickCodeModel(machine) {
  const vram = machine.gpu?.vendor === 'nvidia' ? machine.gpu.vramGB : 0;
  if (vram >= 12) return 'qwen2.5-coder:14b';
  if (vram >= 6) return 'qwen2.5-coder:7b';
  if (machine.ramGB >= 32) return 'qwen2.5-coder:7b';
  if (machine.ramGB >= 12) return 'qwen2.5-coder:3b';
  return 'qwen2.5-coder:1.5b';
}

async function readNvidiaGpu() {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '--query-gpu=name,memory.total',
      '--format=csv,noheader,nounits',
    ]);
    const [name, total] = stdout.trim().split('\n')[0].split(',').map((s) => s.trim());
    if (Number(total) > 0) {
      return { vendor: 'nvidia', name, vramGB: Math.round(Number(total) / 1024) };
    }
  } catch {
    // No nvidia-smi: CPU-only (AMD/integrated cards are not wired yet).
  }
  return null;
}

export async function readMachine() {
  let diskFreeGB = null;
  try {
    const stats = statfsSync(process.cwd());
    diskFreeGB = Math.round((Number(stats.bavail) * Number(stats.bsize)) / 1024 ** 3);
  } catch {
    // Some filesystems do not expose statfs; the report just shows null.
  }
  return {
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    cores: os.cpus().length,
    ramGB: Math.round(os.totalmem() / 1024 ** 3),
    diskFreeGB,
    gpu: await readNvidiaGpu(),
  };
}

/** Engine endpoints for the benchmarks, derived from the parsed config. */
export function enginesFromConfig(config) {
  return {
    glmBase: config.glm.apiBase,
    codeModel: config.glm.model,
    voiceBase: config.voice.tts?.engine === 'openai' ? config.voice.tts.baseUrl : null,
    voiceModel: config.voice.tts?.model ?? '',
    voiceId: config.voice.tts?.voiceId ?? '',
    imageBase: config.image.apiBase || null,
    imageModel: config.image.model,
  };
}

async function timed(fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    return { ok: true, seconds: Math.round((Date.now() - startedAt) / 100) / 10, detail };
  } catch (error) {
    return {
      ok: false,
      seconds: Math.round((Date.now() - startedAt) / 100) / 10,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function chat(base, key, model, messages, timeoutMs, jsonMode = false) {
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.length === 0) throw new Error('empty_response');
  return text;
}

export function loadReport() {
  try {
    if (!existsSync(REPORT_FILE)) return null;
    return JSON.parse(readFileSync(REPORT_FILE, 'utf8'));
  } catch {
    return null;
  }
}

export function saveReport(report) {
  try {
    writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n');
  } catch {
    // A read-only checkout still runs; the report just is not cached.
  }
}

/**
 * Runs the per-kind benchmarks against the local engines. `engines` carries
 * the base URLs and models from parseConfig (local mode). Returns the
 * report: machine facts, chosen model, one entry per kind.
 */
export async function measureMachine({ machine, engines }) {
  const report = {
    measuredAt: new Date().toISOString(),
    machine,
    codeModel: engines.codeModel,
    kinds: {},
  };

  // First run only: the code model has to be downloaded before it can be
  // benchmarked. Best-effort — an operator-provided custom model server skips it.
  const ollamaBase = engines.glmBase.replace(/\/v1$/, '');
  const isOllama =
    /^https?:\/\/(ollama|localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(ollamaBase) || ollamaBase.endsWith(':11434');
  if (engines.pullModel === false || !isOllama) {
    report.pull = { ok: true, seconds: 0, detail: 'skipped (custom model server)' };
  } else {
    report.pull = await timed(async () => {
      const res = await fetch(`${ollamaBase}/api/pull`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: engines.codeModel, stream: false }),
        signal: AbortSignal.timeout(1_800_000),
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      return 'model ready';
    });
  }

  const benchText = async () => {
    const text = await chat(
      engines.glmBase,
      'local',
      engines.codeModel,
      [{ role: 'user', content: 'Reply with the single word: ok' }],
      BUDGETS.text
    );
    return `${text.slice(0, 40)}…`;
  };
  const benchGameCode = async () => {
    const { parseGameCodeFiles, GAME_SYSTEM_PROMPT } = await import('./gameCode.mjs');
    const text = await chat(
      engines.glmBase,
      'local',
      engines.codeModel,
      [
        { role: 'system', content: GAME_SYSTEM_PROMPT },
        {
          role: 'user',
          content:
            'Task brief: add a simple HealthPotion item script. One file: scripts/health_potion.gd ' +
            'with a class_name HealthPotion extends Resource, an export var heal_amount := 20, ' +
            'and a use() function. Return the JSON object with that one file.',
        },
      ],
      BUDGETS['game-code'],
      true
    );
    const { files } = parseGameCodeFiles(text);
    return `${files.length} file(s): ${files[0]?.path ?? 'none'}`;
  };
  const benchVoice = async () => {
    const res = await fetch(`${engines.voiceBase}/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer local' },
      body: JSON.stringify({
        model: engines.voiceModel,
        input: 'ok',
        voice: engines.voiceId,
      }),
      signal: AbortSignal.timeout(BUDGETS.voice),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512) throw new Error('tiny_audio_response');
    return `${Math.round(buf.length / 1024)} KB audio`;
  };
  const benchImage = async () => {
    const res = await fetch(`${engines.imageBase}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer local' },
      body: JSON.stringify({
        model: engines.imageModel,
        prompt: 'a green crystal, simple, white background',
        size: '512x512',
        n: 1,
      }),
      signal: AbortSignal.timeout(BUDGETS.image),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const data = await res.json();
    const first = data?.data?.[0];
    const b64 = first?.b64_json;
    if (typeof b64 === 'string' && b64.length > 0) return `b64 image, ${Math.round(b64.length / 1024)} KB`;
    if (typeof first?.url === 'string') return `image url: ${first.url.slice(0, 60)}…`;
    throw new Error('no_image_in_response');
  };

  report.kinds['text-glm'] = await timed(benchText);
  report.kinds['game-code'] = await timed(benchGameCode);
  if (engines.voiceBase) report.kinds.voice = await timed(benchVoice);
  if (engines.imageBase) report.kinds.image = await timed(benchImage);

  return report;
}

/** Capabilities = the measured kinds that passed, in catalog order. */
export function capabilitiesFromReport(report) {
  const order = ['text-glm', 'game-code', 'voice', 'image'];
  return order.filter((kind) => report?.kinds?.[kind]?.ok);
}

/** One-line-per-kind human summary, printed by the installer and the agent. */
export function formatReport(report) {
  const lines = [
    `machine: ${report.machine.cores} cores, ${report.machine.ramGB} GB RAM` +
      (report.machine.gpu
        ? `, GPU ${report.machine.gpu.name} ${report.machine.gpu.vramGB} GB`
        : ', no NVIDIA GPU (CPU mode)') +
      (report.machine.diskFreeGB != null ? `, ${report.machine.diskFreeGB} GB free disk` : ''),
    `code model: ${report.codeModel}`,
  ];
  for (const [kind, result] of Object.entries(report.kinds)) {
    lines.push(
      `${result.ok ? 'PASS' : 'FAIL'}  ${kind.padEnd(10)} ${result.seconds}s — ${String(result.detail).slice(0, 80)}`
    );
  }
  const caps = capabilitiesFromReport(report);
  lines.push(caps.length > 0 ? `this node runs: ${caps.join(', ')}` : 'this node runs: nothing yet');
  return lines.join('\n');
}
