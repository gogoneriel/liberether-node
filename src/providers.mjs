/**
 * Job providers. A provider receives the claimed job and the config and
 * returns the result object stored on the job row.
 *
 * Adding a capability = adding a provider here + listing it in NODE_CAPABILITIES.
 * 'voice' is the Cesar turn job (see voice.mjs); Future: 'local-llm' (Ollama).
 */

async function runTextGlm(job, config) {
  const prompt = job.payload?.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new Error('missing_prompt');
  }

  const res = await fetch(`${config.glm.apiBase}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.glm.apiKey}`,
    },
    body: JSON.stringify({
      model: config.glm.model,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    throw new Error(`glm_api_${res.status}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('glm_empty_response');
  }

  return {
    text,
    model: config.glm.model,
    usage: data?.usage ? { total_tokens: data.usage.total_tokens ?? null } : null,
  };
}

import { runVoice } from './voice.mjs';
import { runGameCode } from './gameCode.mjs';
import { runImage } from './image.mjs';

const providers = {
  'text-glm': runTextGlm,
  voice: runVoice,
  'game-code': runGameCode,
  image: runImage,
};

export function providerFor(kind) {
  return providers[kind] ?? null;
}
