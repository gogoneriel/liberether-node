import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilitiesFromReport, formatReport, pickCodeModel } from './machine.mjs';

test('pickCodeModel follows the machine tiers', () => {
  // No GPU: RAM decides, with the smallest model as the floor.
  assert.equal(pickCodeModel({ cores: 8, ramGB: 8, gpu: null }), 'qwen2.5-coder:1.5b');
  assert.equal(pickCodeModel({ cores: 8, ramGB: 16, gpu: null }), 'qwen2.5-coder:3b');
  assert.equal(pickCodeModel({ cores: 8, ramGB: 64, gpu: null }), 'qwen2.5-coder:7b');
  // NVIDIA GPU: VRAM decides.
  assert.equal(
    pickCodeModel({ cores: 8, ramGB: 16, gpu: { vendor: 'nvidia', name: 'RTX 4060', vramGB: 8 } }),
    'qwen2.5-coder:7b'
  );
  assert.equal(
    pickCodeModel({ cores: 8, ramGB: 32, gpu: { vendor: 'nvidia', name: 'RTX 4090', vramGB: 24 } }),
    'qwen2.5-coder:14b'
  );
  // Other vendors are not wired yet: RAM tiers apply.
  assert.equal(
    pickCodeModel({ cores: 8, ramGB: 64, gpu: { vendor: 'amd', name: '780M', vramGB: 16 } }),
    'qwen2.5-coder:7b'
  );
});

test('capabilitiesFromReport keeps only the kinds that passed, in catalog order', () => {
  const report = {
    machine: { cores: 8, ramGB: 16, gpu: null },
    codeModel: 'qwen2.5-coder:3b',
    kinds: {
      'text-glm': { ok: true, seconds: 1.2, detail: 'ok…' },
      'game-code': { ok: false, seconds: 300, detail: 'timeout' },
      voice: { ok: true, seconds: 3, detail: '42 KB audio' },
      image: { ok: false, seconds: 600, detail: 'http_500' },
    },
  };
  assert.deepEqual(capabilitiesFromReport(report), ['text-glm', 'voice']);
  assert.deepEqual(capabilitiesFromReport(null), []);
  assert.deepEqual(capabilitiesFromReport({ machine: {}, codeModel: 'x', kinds: {} }), []);
});

test('formatReport prints one PASS/FAIL line per kind and the final list', () => {
  const report = {
    machine: { cores: 8, ramGB: 16, gpu: null, diskFreeGB: 380 },
    codeModel: 'qwen2.5-coder:3b',
    kinds: {
      'text-glm': { ok: true, seconds: 1.2, detail: 'ok…' },
      'game-code': { ok: false, seconds: 300, detail: 'game_code_bad_json' },
    },
  };
  const text = formatReport(report);
  assert.ok(text.includes('8 cores, 16 GB RAM'));
  assert.ok(text.includes('no NVIDIA GPU'));
  assert.ok(text.includes('PASS  text-glm'));
  assert.ok(text.includes('FAIL  game-code'));
  assert.ok(text.includes('this node runs: text-glm'));
});
