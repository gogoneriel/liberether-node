import test from 'node:test';
import assert from 'node:assert/strict';
import { claimWaitSec, parseConfig } from './config.mjs';

test('parseConfig requires wallet url and a node api key', () => {
  const config = parseConfig({});
  assert.deepEqual(config.problems, [
    'WALLET_API_URL is required',
    'NODE_API_KEY must start with le_node_',
  ]);
});

test('parseConfig derives text-glm capability from the GLM key', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    GLM_API_KEY: 'sk-test',
  });
  assert.equal(config.problems.length, 0);
  assert.deepEqual(config.capabilities, ['text-glm', 'game-code']);
});

test('parseConfig flags capabilities without a configured provider', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    NODE_CAPABILITIES: 'text-glm,image',
  });
  assert.equal(config.problems.length, 2); // no GLM key + unknown image provider
  assert.ok(config.problems.some((line) => line.includes('text-glm')));
  assert.ok(config.problems.some((line) => line.includes('image')));
});

test('parseConfig clamps tuning values', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    MAX_CONCURRENT_JOBS: '0',
    POLL_INTERVAL_SEC: '-3',
  });
  assert.equal(config.maxConcurrentJobs, 1);
  assert.equal(config.pollIntervalSec, 1);
  assert.equal(config.idlePollIntervalSec, 30);
});

test('claimWaitSec stays fast after a job and follows the wallet hint while idle', () => {
  const now = 1_000_000;
  const base = { pollIntervalSec: 5, idlePollIntervalSec: 30, now };
  assert.equal(claimWaitSec({ ...base, busyUntil: now + 1000, pollAfterSec: 30 }), 5);
  assert.equal(claimWaitSec({ ...base, busyUntil: now - 1, pollAfterSec: 30 }), 30);
  assert.equal(claimWaitSec({ ...base, busyUntil: 0, pollAfterSec: 15 }), 15);
  assert.equal(claimWaitSec({ ...base, busyUntil: 0 }), 30);
  assert.equal(claimWaitSec({ ...base, busyUntil: 0, pollAfterSec: 0 }), 1);
  assert.equal(claimWaitSec({ ...base, busyUntil: 0, pollAfterSec: 500 }), 120);
});

test('parseConfig derives the voice capability only with model + speech + stt keys', () => {
  const base = {
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    GLM_API_KEY: 'sk-test',
  };

  // No speech keys at all: text only, voice engines null.
  const textOnly = parseConfig(base);
  assert.deepEqual(textOnly.capabilities, ['text-glm', 'game-code']);
  assert.equal(textOnly.voice.tts, null);
  assert.equal(textOnly.voice.stt, null);

  // ElevenLabs key without a voice id: can transcribe, cannot speak.
  const noSpeak = parseConfig({ ...base, ELEVENLABS_API_KEY: 'xi' });
  assert.deepEqual(noSpeak.capabilities, ['text-glm', 'game-code']);
  assert.equal(noSpeak.voice.stt.engine, 'elevenlabs');
  assert.equal(noSpeak.voice.tts, null);

  // ElevenLabs key + voice id: voice announced, both engines elevenlabs.
  const eleven = parseConfig({ ...base, ELEVENLABS_API_KEY: 'xi', ELEVENLABS_VOICE_ID: 'v9' });
  assert.deepEqual(eleven.capabilities, ['text-glm', 'game-code', 'voice']);
  assert.equal(eleven.voice.tts.engine, 'elevenlabs');
  assert.equal(eleven.voice.stt.engine, 'elevenlabs');

  // OpenAI-style server: voice announced with both engines openai.
  const openai = parseConfig({
    ...base,
    VOICE_SPEECH_BASE_URL: 'http://tts.local/v1',
    VOICE_SPEECH_API_KEY: 'k',
    VOICE_SPEECH_VOICE: 'alloy',
  });
  assert.deepEqual(openai.capabilities, ['text-glm', 'game-code', 'voice']);
  assert.equal(openai.voice.tts.engine, 'openai');
  assert.equal(openai.voice.stt.engine, 'openai');
  assert.equal(openai.voice.stt.model, 'whisper-1');
});

test('parseConfig flags a requested voice capability without its keys', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    GLM_API_KEY: 'sk-test',
    NODE_CAPABILITIES: 'text-glm,voice',
  });
  // The capability stays requested but the problem stops the agent from
  // starting, exactly like text-glm without a GLM key.
  assert.equal(config.problems.length, 1);
  assert.ok(config.problems[0].includes('voice'));
});

test('parseConfig local mode defaults to the compose engines without any paid key', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    NODE_AI_MODE: 'local',
  });
  assert.equal(config.aiMode, 'local');
  assert.equal(config.problems.length, 0);
  assert.equal(config.glm.apiBase, 'http://ollama:11434/v1');
  assert.equal(config.glm.apiKey, 'local');
  assert.equal(config.glm.model, 'qwen2.5-coder:3b');
  assert.equal(config.voice.tts.engine, 'openai');
  assert.equal(config.voice.tts.baseUrl, 'http://speaches:8000/v1');
  assert.equal(config.voice.tts.voiceId, 'alba');
  assert.equal(config.voice.tts.model, 'piper');
  assert.equal(config.voice.stt.engine, 'openai');
  assert.equal(config.image.apiBase, 'http://localai:8080/v1');
  assert.equal(config.image.model, 'sd-turbo');
  assert.equal(config.image.apiKey, 'local');
  // Capabilities come from the machine report, so a fresh install announces
  // nothing until the measurement runs — never a paid API call.
  assert.ok(Array.isArray(config.capabilities));
});

test('parseConfig api mode keeps the old behavior when NODE_AI_MODE is empty', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    GLM_API_KEY: 'sk-test',
  });
  assert.equal(config.aiMode, 'api');
  assert.deepEqual(config.capabilities, ['text-glm', 'game-code']);
});

test('parseConfig local mode respects explicit engine overrides', () => {
  const config = parseConfig({
    WALLET_API_URL: 'https://wallet.liberether.com',
    NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
    NODE_AI_MODE: 'local',
    GLM_API_BASE: 'http://my-server:1234/v1',
    GLM_MODEL: 'my-model',
    VOICE_SPEECH_BASE_URL: 'http://my-voice:9000/v1',
    VOICE_SPEECH_VOICE: 'my-voice',
  });
  assert.equal(config.glm.apiBase, 'http://my-server:1234/v1');
  assert.equal(config.glm.model, 'my-model');
  assert.equal(config.voice.tts.baseUrl, 'http://my-voice:9000/v1');
  assert.equal(config.voice.tts.voiceId, 'my-voice');
});
