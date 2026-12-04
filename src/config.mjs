/**
 * LiberEther node agent configuration (environment-driven).
 *
 * Required:
 *   WALLET_API_URL   LiberWallet base URL, e.g. https://wallet.liberether.com
 *   NODE_API_KEY     the le_node_... key shown once at registration
 *
 * NODE_AI_MODE chooses where the AI runs:
 *   local (default for the one-command installer) — the models run on this
 *     machine through the compose services (Ollama, Speaches, LocalAI).
 *     No paid API key: the cost is electricity.
 *   api — the operator's own keys, exactly like V1:
 *     GLM_API_KEY      enables the 'text-glm' capability
 *     GLM_API_BASE     default https://open.bigmodel.cn/api/paas/v4 (OpenAI-compatible)
 *     GLM_MODEL        default glm-4.6
 *
 * In local mode the capabilities come from the machine measurement
 * (.machine-report.json, see machine.mjs), not from keys: the node only
 * announces what it benchmarked as working on this hardware.
 *
 * Voice (Cesar turns; also needs the model above):
 *   elevenlabs:  ELEVENLABS_API_KEY (+ ELEVENLABS_VOICE_ID to speak)
 *   openai:      VOICE_SPEECH_BASE_URL + VOICE_SPEECH_API_KEY (+ a voice for
 *   speaking) — any OpenAI-style server, including self-hosted open-source
 *   speech servers. In local mode this defaults to the Speaches service.
 *
 * Image (in local mode this defaults to the LocalAI service):
 *   IMAGE_API_BASE, IMAGE_MODEL
 *
 * Tuning:
 *   NODE_CAPABILITIES       comma list; default derives from the mode
 *   MAX_CONCURRENT_JOBS     default 1
 *   HEARTBEAT_INTERVAL_SEC   default 30
 *   POLL_INTERVAL_SEC       default 5 (used for 2 minutes after a job)
 *   IDLE_POLL_INTERVAL_SEC  default 30 (used while no job has arrived)
 */

import { capabilitiesFromReport, loadReport } from './machine.mjs';

export function parseConfig(env = process.env) {
  const walletApiUrl = (env.WALLET_API_URL ?? '').trim().replace(/\/+$/, '');
  const nodeApiKey = (env.NODE_API_KEY ?? '').trim();

  const problems = [];
  if (!walletApiUrl) problems.push('WALLET_API_URL is required');
  if (!nodeApiKey.startsWith('le_node_')) problems.push('NODE_API_KEY must start with le_node_');

  const aiMode = (env.NODE_AI_MODE ?? '').trim().toLowerCase() === 'local' ? 'local' : 'api';

  const glmApiBase = (
    env.GLM_API_BASE ?? (aiMode === 'local' ? 'http://ollama:11434/v1' : 'https://open.bigmodel.cn/api/paas/v4')
  ).trim();
  const glmApiKey = (env.GLM_API_KEY ?? (aiMode === 'local' ? 'local' : '')).trim();
  const report = aiMode === 'local' ? loadReport() : null;
  const glmModel = (
    env.GLM_MODEL ?? (aiMode === 'local' ? report?.codeModel || 'qwen2.5-coder:3b' : 'glm-4.6')
  ).trim();

  // --- Voice engines (each side chosen separately) ---------------------------
  const elevenKey = (env.ELEVENLABS_API_KEY ?? '').trim();
  const elevenVoiceId = (env.ELEVENLABS_VOICE_ID ?? '').trim();
  const elevenBase = (env.ELEVENLABS_BASE_URL ?? 'https://api.elevenlabs.io').trim();
  let speechBase = (env.VOICE_SPEECH_BASE_URL ?? '').trim();
  let speechKey = (env.VOICE_SPEECH_API_KEY ?? '').trim();
  let speechVoice = (env.VOICE_SPEECH_VOICE ?? '').trim();
  let speechModel = (env.VOICE_SPEECH_MODEL ?? '').trim();
  const transcribeModel = (env.VOICE_TRANSCRIBE_MODEL ?? '').trim();
  if (aiMode === 'local') {
    if (!speechBase) speechBase = 'http://speaches:8000/v1';
    // A self-hosted speech server needs no key; the operator's own key wins.
    speechKey = speechKey || 'local';
    speechVoice = speechVoice || 'alba';
    speechModel = speechModel || 'piper';
  }
  const wantedTts = (env.VOICE_TTS_PROVIDER ?? '').trim().toLowerCase();
  const wantedStt = (env.VOICE_STT_PROVIDER ?? '').trim().toLowerCase();

  const elevenTtsReady = Boolean(elevenKey && elevenVoiceId);
  const openaiTtsReady = Boolean(speechBase && speechKey && speechVoice);
  const elevenSttReady = Boolean(elevenKey);
  const openaiSttReady = Boolean(speechBase && speechKey);

  const ttsEngine =
    wantedTts === 'elevenlabs' || (wantedTts === '' && elevenTtsReady)
      ? 'elevenlabs'
      : wantedTts === 'openai' || (wantedTts === '' && openaiTtsReady)
        ? 'openai'
        : '';
  const sttEngine =
    wantedStt === 'elevenlabs' || (wantedStt === '' && elevenSttReady)
      ? 'elevenlabs'
      : wantedStt === 'openai' || (wantedStt === '' && openaiSttReady)
        ? 'openai'
        : '';

  const voice = {
    tts: ttsEngine === 'elevenlabs' && elevenTtsReady
      ? { engine: 'elevenlabs', apiKey: elevenKey, baseUrl: elevenBase, voiceId: elevenVoiceId, model: speechModel || '' }
      : ttsEngine === 'openai' && openaiTtsReady
        ? { engine: 'openai', apiKey: speechKey, baseUrl: speechBase.replace(/\/+$/, ''), voiceId: speechVoice, model: speechModel || 'tts-1' }
        : null,
    stt: sttEngine === 'elevenlabs' && elevenSttReady
      ? { engine: 'elevenlabs', apiKey: elevenKey, baseUrl: elevenBase, model: transcribeModel || '' }
      : sttEngine === 'openai' && openaiSttReady
        ? { engine: 'openai', apiKey: speechKey, baseUrl: speechBase.replace(/\/+$/, ''), model: transcribeModel || 'whisper-1' }
        : null,
  };

  // --- Image engine ----------------------------------------------------------
  const imageApiBase = (
    env.IMAGE_API_BASE ?? (aiMode === 'local' ? 'http://localai:8080/v1' : '')
  )
    .trim()
    .replace(/\/+$/, '');
  const imageModel = (env.IMAGE_MODEL ?? (aiMode === 'local' ? 'sd-turbo' : '')).trim();
  const imageApiKey = (env.IMAGE_API_KEY ?? (aiMode === 'local' ? 'local' : '')).trim();

  // Capabilities the machine can actually run in this process.
  const available = new Set();
  if (glmApiKey) available.add('text-glm');
  if (glmApiKey) available.add('game-code');
  if (glmApiKey && voice.tts && voice.stt) available.add('voice');
  if (imageApiBase) available.add('image');

  const requested = (env.NODE_CAPABILITIES ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  let capabilities;
  if (requested.length > 0) {
    capabilities = requested;
  } else if (aiMode === 'local') {
    // Only what this machine benchmarked as working (machine.mjs).
    capabilities = capabilitiesFromReport(report).filter((kind) => available.has(kind));
  } else {
    capabilities = [...available];
  }

  const missingDeps = capabilities.filter((kind) => !available.has(kind));
  for (const kind of missingDeps) {
    problems.push(
      `capability '${kind}' requested but its provider is not configured (e.g. missing API key)`
    );
  }

  return {
    walletApiUrl,
    nodeApiKey,
    aiMode,
    capabilities: [...new Set(capabilities)],
    glm: { apiBase: glmApiBase.replace(/\/+$/, ''), apiKey: glmApiKey, model: glmModel },
    voice,
    image: { apiBase: imageApiBase, model: imageModel, apiKey: imageApiKey },
    maxConcurrentJobs: Math.max(1, Number.parseInt(env.MAX_CONCURRENT_JOBS ?? '1', 10) || 1),
    heartbeatIntervalSec: Math.max(5, Number.parseInt(env.HEARTBEAT_INTERVAL_SEC ?? '30', 10) || 30),
    pollIntervalSec: Math.max(1, Number.parseInt(env.POLL_INTERVAL_SEC ?? '5', 10) || 5),
    idlePollIntervalSec: Math.max(1, Number.parseInt(env.IDLE_POLL_INTERVAL_SEC ?? '30', 10) || 30),
    problems,
  };
}

/** How long a node keeps the fast poll after it received a job. */
export const CLAIM_BUSY_WINDOW_MS = 2 * 60 * 1000;

/**
 * Seconds to wait before the next claim.
 * The two minutes after a job stay on the fast poll. Otherwise the wallet's
 * pollAfterSec wins (clamped), and the local idle default is the fallback.
 */
export function claimWaitSec({ pollIntervalSec, idlePollIntervalSec, busyUntil, now, pollAfterSec }) {
  if (now < busyUntil) return pollIntervalSec;
  const hinted = Number(pollAfterSec);
  if (Number.isFinite(hinted)) return Math.min(120, Math.max(1, hinted));
  return idlePollIntervalSec;
}
