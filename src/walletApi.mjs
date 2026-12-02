/**
 * LiberWallet API client for the node agent. All calls are outbound HTTPS with
 * the node API key, so the VPS does not need any inbound port for the queue.
 */

export function createWalletApi(config) {
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.nodeApiKey}`,
  };

  async function post(path, body = {}) {
    const res = await fetch(`${config.walletApiUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON error body; fall through with status
    }
    if (!res.ok) {
      const message = json?.error ?? `HTTP ${res.status}`;
      const error = new Error(message);
      error.status = res.status;
      throw error;
    }
    return json ?? {};
  }

  return {
    async heartbeat(payload) {
      return post('/api/nodes/heartbeat', payload);
    },
    async claimJob() {
      return post('/api/nodes/jobs/claim', {});
    },
    async submitResult(jobId, payload) {
      return post(`/api/nodes/jobs/${jobId}/result`, payload);
    },
  };
}
