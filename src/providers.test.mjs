import test from 'node:test';
import assert from 'node:assert/strict';
import { providerFor } from './providers.mjs';
import { runVoice } from './voice.mjs';
import { parseConfig } from './config.mjs';

const baseEnv = {
  WALLET_API_URL: 'https://wallet.liberether.com',
  NODE_API_KEY: 'le_node_' + 'a'.repeat(64),
  GLM_API_KEY: 'sk-test',
  GLM_API_BASE: 'http://glm.local',
  GLM_MODEL: 'test-model',
};

function configWithVoice(env = {}) {
  return parseConfig({
    ...baseEnv,
    VOICE_SPEECH_BASE_URL: 'http://tts.local/v1',
    VOICE_SPEECH_API_KEY: 'speech-key',
    VOICE_SPEECH_VOICE: 'alloy',
    ...env,
  });
}

test('text-glm provider exists and rejects jobs without a prompt', async () => {
  const provider = providerFor('text-glm');
  assert.ok(provider);
  await assert.rejects(provider({ id: 'j1', payload: {} }, {}), /missing_prompt/);
});

test('unknown kinds have no provider', () => {
  assert.equal(providerFor('local-llm'), null);
  assert.equal(providerFor('video'), null);
});

test('game-code provider rejects a brief-less job without calling anything', async () => {
  const provider = providerFor('game-code');
  assert.ok(provider);
  await assert.rejects(provider({ id: 'g1', payload: {} }, configWithVoice()), /missing_brief/);
});

test('game-code provider validates paths and forbidden calls', async () => {
  const provider = providerFor('game-code');
  assert.ok(provider);
  const config = configWithVoice();

  const originalFetch = globalThis.fetch;
  const reply = (files) =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ files }) } }] }),
      { status: 200 }
    );
  globalThis.fetch = async () =>
    reply([{ path: 'scripts/hud.gd', content: 'extends Control\n' }]);
  try {
    const ok = await provider({ id: 'g2', payload: { brief: 'b' } }, config);
    assert.equal(ok.files.length, 1);
    assert.equal(ok.files[0].path, 'scripts/hud.gd');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Path outside the allowlist.
  globalThis.fetch = async () =>
    reply([{ path: '../evil.gd', content: 'x' }]);
  try {
    await assert.rejects(
      provider({ id: 'g3', payload: { brief: 'b' } }, config),
      /game_code_bad_path/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Forbidden call inside the content.
  globalThis.fetch = async () =>
    reply([{ path: 'scripts/evil.gd', content: 'OS.execute("rm")\n' }]);
  try {
    await assert.rejects(
      provider({ id: 'g4', payload: { brief: 'b' } }, config),
      /game_code_forbidden_call/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('voice provider exists and rejects an empty turn without calling anything', async () => {
  const provider = providerFor('voice');
  assert.ok(provider);
  const config = configWithVoice();
  await assert.rejects(provider({ id: 'j1', payload: { mode: 'text' } }, config), /empty_turn/);
  await assert.rejects(
    provider({ id: 'j2', payload: { mode: 'audio', audioB64: '' } }, config),
    /missing_audio/
  );
});

test('voice provider runs a text turn end to end with mocked fetch', async () => {
  const config = configWithVoice();
  assert.equal(config.voice.tts.engine, 'openai');
  assert.equal(config.voice.stt.engine, 'openai');

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('/chat/completions')) {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Oi! Tudo bem?' } }] }),
        { status: 200 }
      );
    }
    if (target.endsWith('/audio/speech')) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const result = await runVoice(
      {
        id: 'j3',
        payload: {
          mode: 'text',
          locale: 'pt',
          persona: 'persona-x',
          text: 'Oi César',
          history: [{ speaker: 'user', text: 'hey' }],
        },
      },
      config
    );
    assert.deepEqual(result, {
      transcript: 'Oi César',
      reply: 'Oi! Tudo bem?',
      audioB64: Buffer.from([1, 2, 3]).toString('base64'),
      mime: 'audio/mpeg',
    });
    assert.deepEqual(calls, ['http://glm.local/chat/completions', 'http://tts.local/v1/audio/speech']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('voice provider speaks through ElevenLabs when its keys are set', async () => {
  const config = configWithVoice({
    ELEVENLABS_API_KEY: 'xi',
    ELEVENLABS_VOICE_ID: 'voice-9',
    VOICE_SPEECH_BASE_URL: '',
    VOICE_SPEECH_API_KEY: '',
    VOICE_SPEECH_VOICE: '',
  });
  assert.equal(config.voice.tts.engine, 'elevenlabs');
  assert.equal(config.voice.stt.engine, 'elevenlabs');

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('/chat/completions')) {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Olá!' } }] }),
        { status: 200 }
      );
    }
    if (target.includes('/v1/text-to-speech/')) {
      return new Response(new Uint8Array([9, 9]), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const result = await runVoice(
      { id: 'j4', payload: { mode: 'text', text: 'Oi', persona: 'p', locale: 'pt' } },
      config
    );
    assert.equal(result.reply, 'Olá!');
    assert.equal(result.audioB64, Buffer.from([9, 9]).toString('base64'));
    assert.ok(calls[1].startsWith('https://api.elevenlabs.io/v1/text-to-speech/voice-9'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('game-code provider retries without response_format when the endpoint rejects it', async () => {
  const provider = providerFor('game-code');
  const config = configWithVoice();

  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (body.response_format) {
      return new Response(JSON.stringify({ error: 'response_format not supported' }), { status: 400 });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ files: [{ path: 'scripts/hud.gd', content: 'extends Control\n' }] }) } }],
      }),
      { status: 200 }
    );
  };
  try {
    const ok = await provider({ id: 'g5', payload: { brief: 'b' } }, config);
    assert.equal(ok.files.length, 1);
    assert.equal(requests.length, 2);
    assert.ok(requests[0].response_format);
    assert.equal(requests[1].response_format, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('image provider rejects a prompt-less job and a missing engine without calling anything', async () => {
  const provider = providerFor('image');
  assert.ok(provider);
  const config = parseConfig({
    ...baseEnv,
    IMAGE_API_BASE: 'http://img.local/v1',
    IMAGE_MODEL: 'sd-turbo',
    IMAGE_API_KEY: 'img-key',
  });
  await assert.rejects(provider({ id: 'i1', payload: {} }, config), /missing_prompt/);
  await assert.rejects(
    provider({ id: 'i2', payload: { prompt: 'a crystal' } }, configWithVoice()),
    /image_not_configured/
  );
});

test('image provider returns the generated image, base64, capped in size', async () => {
  const provider = providerFor('image');
  const config = parseConfig({
    ...baseEnv,
    IMAGE_API_BASE: 'http://img.local/v1',
    IMAGE_MODEL: 'sd-turbo',
    IMAGE_API_KEY: 'img-key',
  });

  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    seen.push({ target, options });
    if (target.endsWith('/images/generations')) {
      return new Response(
        JSON.stringify({ data: [{ b64_json: Buffer.from('fake-png').toString('base64') }] }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const result = await provider({ id: 'i3', payload: { prompt: 'a green crystal' } }, config);
    assert.equal(result.imageB64, Buffer.from('fake-png').toString('base64'));
    assert.equal(result.model, 'sd-turbo');
    assert.equal(result.size, '512x512');
    assert.equal(seen[0].target, 'http://img.local/v1/images/generations');
    const body = JSON.parse(seen[0].options.body);
    assert.equal(body.prompt, 'a green crystal');
    assert.equal(body.n, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // An oversized answer is refused instead of blowing up the job row.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [{ b64_json: 'a'.repeat(2_500_000) }] }), { status: 200 });
  try {
    await assert.rejects(
      provider({ id: 'i4', payload: { prompt: 'big' } }, config),
      /image_too_large/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
