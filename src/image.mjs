/**
 * 'image' provider: one prompt -> one small image, base64-encoded inside the
 * job result (no storage service). Works with any OpenAI-compatible
 * /images/generations endpoint: the LocalAI compose service in local mode,
 * or the operator's own image API in api mode.
 */

const MAX_IMAGE_B64_BYTES = 2_400_000; // ~1.8 MB decoded: fits the result row.
const TIMEOUT_MS = 600_000;

export async function runImage(job, config) {
  const prompt = job.payload?.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new Error('missing_prompt');
  }
  if (!config.image.apiBase) {
    throw new Error('image_not_configured');
  }

  const res = await fetch(`${config.image.apiBase}/images/generations`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.image.apiKey || 'local'}`,
    },
    body: JSON.stringify({
      model: config.image.model,
      prompt,
      size: '512x512',
      n: 1,
      response_format: 'b64_json',
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`image_api_${res.status}`);
  }

  const data = await res.json();
  const first = data?.data?.[0];
  let b64 = first?.b64_json;

  if (typeof b64 !== 'string' || b64.length === 0) {
    // Some servers answer with a URL instead; fetch it and encode here.
    const url = first?.url;
    if (typeof url !== 'string' || url.length === 0) throw new Error('image_empty_response');
    if (!/^https:\/\//.test(url)) throw new Error('image_unsupported_url');
    const imgRes = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!imgRes.ok) throw new Error(`image_fetch_${imgRes.status}`);
    b64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
  }

  if (Buffer.byteLength(b64, 'utf8') > MAX_IMAGE_B64_BYTES) {
    throw new Error('image_too_large');
  }

  return {
    imageB64: b64,
    model: config.image.model,
    size: '512x512',
    usage: data?.usage ? { total_tokens: data.usage.total_tokens ?? null } : null,
  };
}
