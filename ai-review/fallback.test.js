import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackResult, parseFallbackProvider } from './fallback.js';

const result = (provider, state, detail = '') => ({ provider, state, findings: [], detail });

test('fallback_provider is empty or one provider', () => {
  assert.equal(parseFallbackProvider(undefined), '');
  assert.equal(parseFallbackProvider(''), '');
  for (const provider of ['codex', 'claude', 'opencode', 'muse']) {
    assert.equal(parseFallbackProvider(provider), provider);
  }
});

test('fallback_provider rejects lists and unknown providers', () => {
  assert.throws(() => parseFallbackProvider('codex,claude'), /fallback_provider must be one of/);
  assert.throws(() => parseFallbackProvider('bogus'), /"bogus"/);
});

test('a clean or findings backup replaces the quota result unchanged', () => {
  const clean = result('opencode', 'clean');
  const findings = { ...result('opencode', 'findings'), findings: [{ path: 'a.js', line: 1 }] };
  assert.deepEqual(fallbackResult(result('codex', 'quota'), clean), clean);
  assert.deepEqual(fallbackResult(result('codex', 'quota'), findings), findings);
});

test('a backup timeout keeps the normal timeout rule and names both providers', () => {
  const got = fallbackResult(result('codex', 'quota'), result('muse', 'timeout', 'too slow'));
  assert.equal(got.state, 'timeout');
  assert.equal(got.detail, 'codex quota exhausted; fallback muse: too slow');
});

test('backup quota, skip and errors fail closed and name both providers', () => {
  const quota = fallbackResult(result('codex', 'quota'), result('claude', 'quota'));
  assert.equal(quota.state, 'error');
  assert.match(quota.detail, /codex.*claude.*also exhausted/);
  const skipped = fallbackResult(result('muse', 'quota'), result('opencode', 'skipped', 'draft'));
  assert.equal(skipped.state, 'error');
  assert.match(skipped.detail, /muse.*opencode.*skipped: draft/);
  const failed = fallbackResult(result('claude', 'quota'), result('codex', 'error', 'API failed'));
  assert.equal(failed.state, 'error');
  assert.match(failed.detail, /claude.*codex.*API failed/);
  const pending = fallbackResult(result('claude', 'quota'), result('codex', 'pending'));
  assert.equal(pending.state, 'error');
  assert.match(pending.detail, /pending/);
});
