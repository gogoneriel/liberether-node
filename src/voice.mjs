/**
 * Cesar voice turn provider (`voice` capability).
 *
 * One job = one push-to-talk turn: transcribe the audio (audio mode), write
 * the reply with the operator's own model key, speak it with the operator's
 * own speech engine, and return base64 audio.
 *
 * Speech and transcription are chosen separately in the .env, and the wallet
 * never copies its keys here:
 *   elevenlabs: ELEVENLABS_API_KEY (+ ELEVENLABS_VOICE_ID for speaking)
 *   openai:     any OpenAI-style server (/audio/speech and /audio/transcriptions,
 *               including self-hosted open-source servers)
 */

const ELEVENLABS_DEFAULT_BASE = 'https://api.elevenlabs.io';

/** Fallback persona when the job payload carries none (test jobs). */
const DEFAULT_PERSONA =
  'You are César, the LiberEther voice assistant. Answer in the user language, short, friendly and to the point. No markdown: your reply is spoken aloud.';

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

async function fetchOrThrow(url, options, label) {
  const res = await fetch(url, options);
  if (!res.ok) {
    throw new Error(`${label}_${res.status}`);
  }
  return res;
}

/** Transcribe one turn. Returns the plain text. */
async function transcribe(audioB64, locale, config) {
  const stt = config.voice.stt;
  if (!stt) throw new Error('voice_stt_not_configured');

  const bytes = Buffer.from(audioB64, 'base64');

  if (stt.engine === 'elevenlabs') {
    const form = new FormData();
    form.append('model_id', stt.model || 'scribe_v1');
    if (locale) form.append('language_code', locale);
    form.append('file', new Blob([bytes]), 'turn.webm');
    const res = await fetchOrThrow(
      `${stt.baseUrl}/v1/speech-to-text`,
      {
        method: 'POST',
        headers: { 'xi-api-key': stt.apiKey },
        body: form,
        signal: AbortSignal.timeout(120_000),
      },
      'voice_stt'
    );
    const json = await res.json();
    const text = typeof json?.text === 'string' ? json.text.trim() : '';
    if (!text) throw new Error('voice_stt_empty');
    return text;
  }

  // OpenAI-style /audio/transcriptions.
  const form = new FormData();
  form.append('model', stt.model || 'whisper-1');
  if (locale) form.append('language', locale);
  form.append('file', new Blob([bytes]), 'turn.webm');
  const res = await fetchOrThrow(
    `${stt.baseUrl}/audio/transcriptions`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${stt.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    },
    'voice_stt'
  );
  const json = await res.json();
  const text = typeof json?.text === 'string' ? json.text.trim() : '';
  if (!text) throw new Error('voice_stt_empty');
  return text;
}

/** The model's reply text for this turn. */
async function chatReply(persona, history, userText, config) {
  const glm = config.glm;
  const messages = [{ role: 'system', content: persona }];
  for (const entry of Array.isArray(history) ? history : []) {
    if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) continue;
    messages.push({ role: entry.speaker === 'agent' ? 'assistant' : 'user', content: entry.text });
  }
  messages.push({ role: 'user', content: userText });

  const res = await fetchOrThrow(
    `${glm.apiBase}/chat/completions`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${glm.apiKey}` },
      body: JSON.stringify({ model: glm.model, messages }),
      signal: AbortSignal.timeout(120_000),
    },
    'voice_reply'
  );
  const data = await res.json();
  const reply = data?.choices?.[0]?.message?.content;
  if (typeof reply !== 'string' || reply.trim().length === 0) {
    throw new Error('voice_reply_empty');
  }
  return reply.trim();
}

/** Speak the reply. Returns { audioB64, mime }. */
async function speakReply(reply, config) {
  const tts = config.voice.tts;
  if (!tts) throw new Error('voice_tts_not_configured');

  if (tts.engine === 'elevenlabs') {
    const url = `${tts.baseUrl}/v1/text-to-speech/${encodeURIComponent(tts.voiceId)}?output_format=mp3_44100_64`;
    const res = await fetchOrThrow(
      url,
      {
        method: 'POST',
        headers: { 'xi-api-key': tts.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: reply,
          model_id: tts.model || 'eleven_turbo_v2_5',
        }),
        signal: AbortSignal.timeout(120_000),
      },
      'voice_tts'
    );
    return { audioB64: toBase64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  }

  // OpenAI-style /audio/speech.
  const res = await fetchOrThrow(
    `${tts.baseUrl}/audio/speech`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tts.apiKey}` },
      body: JSON.stringify({
        model: tts.model || 'tts-1',
        voice: tts.voiceId,
        input: reply,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(120_000),
    },
    'voice_tts'
  );
  return { audioB64: toBase64(await res.arrayBuffer()), mime: 'audio/mpeg' };
}

/** The `voice` job provider. */
export async function runVoice(job, config) {
  const payload = job.payload ?? {};
  const locale = typeof payload.locale === 'string' ? payload.locale : 'pt';
  const persona =
    typeof payload.persona === 'string' && payload.persona.trim() ? payload.persona : DEFAULT_PERSONA;

  let userText = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (payload.mode === 'audio') {
    if (typeof payload.audioB64 !== 'string' || payload.audioB64.length === 0) {
      throw new Error('missing_audio');
    }
    userText = await transcribe(payload.audioB64, locale, config);
  } else if (!userText && typeof payload.prompt === 'string') {
    // Jobs queued from the operator test form carry `prompt`.
    userText = payload.prompt.trim();
  }
  if (!userText) throw new Error('empty_turn');

  const reply = await chatReply(persona, payload.history, userText, config);
  const { audioB64, mime } = await speakReply(reply, config);
  return { transcript: userText, reply, audioB64, mime };
}
