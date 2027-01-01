import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installMuse, isQuotaFailure, MUSE_OUTPUT_SCHEMA, MUSE_VERSION, releaseTarget, runReview } from './muse.js';
import { sha256Hex } from './opencode.js';

const inTemp = (fn) => () => {
  const temp = mkdtempSync(join(tmpdir(), 'muse-test-'));
  try {
    return fn(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};
const target = { asset: 'muse-x86-linux', sha256: sha256Hex('fake-binary') };
const review = { summary: 'One bug', findings: [{ path: 'a.js', line: 2, body: 'Bug' }] };
const output = `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { text: JSON.stringify(review) } })}\n`;

function fakeExec({ bytes = 'fake-binary', text = output } = {}) {
  const calls = [];
  const exec = (file, args, options = {}) => {
    calls.push({ file, args, options });
    if (file === 'curl') {
      writeFileSync(args[args.indexOf('--output') + 1], bytes);
      return '';
    }
    if (file === 'gh' && args[0] === 'pr') return 'the diff';
    if (file === 'gh') return '{}';
    return text;
  };
  return { calls, exec };
}

const env = (temp, fields = {}) => ({
  META_API_KEY: 'dummy-key',
  GITHUB_REPOSITORY: 'me/repo',
  PR_NUMBER: '7',
  HEAD_SHA: 'abc',
  RUNNER_TEMP: temp,
  ...fields,
});
const apiCall = (calls, fragment) => calls.find((call) => call.file === 'gh' && call.args[1]?.includes(fragment));

test('muse pins both Linux targets and rejects others', () => {
  assert.equal(MUSE_VERSION, '1.5.5-R11585.1');
  assert.equal(releaseTarget('linux', 'x64').sha256.length, 64);
  assert.equal(releaseTarget('linux', 'arm64').asset, 'muse-aarch64-linux');
  assert.throws(() => releaseTarget('darwin', 'arm64'), /only linux-x64 and linux-arm64/);
});

test(
  'muse install downloads the pinned URL, verifies it and makes it executable',
  inTemp((temp) => {
    const { calls, exec } = fakeExec();
    const bin = installMuse({ env: env(temp), platform: 'linux', arch: 'x64', exec, target });
    assert.equal(bin.endsWith('/muse-x86-linux'), true);
    assert.equal(existsSync(bin), true);
    assert.equal(calls[0].file, 'curl');
    assert.match(calls[0].args.at(-1), /version=1\.5\.5-R11585\.1&file=muse-x86-linux$/);
    assert.equal(calls.length, 1);
  }),
);

test(
  'muse install rejects a checksum mismatch',
  inTemp((temp) => {
    const { exec } = fakeExec({ bytes: 'wrong' });
    assert.throws(
      () => installMuse({ env: env(temp), platform: 'linux', arch: 'x64', exec, target }),
      /muse checksum mismatch/,
    );
    const fallback = fakeExec();
    const bin = installMuse({ env: {}, platform: 'linux', arch: 'x64', exec: fallback.exec, target });
    rmSync(join(bin, '..'), { recursive: true, force: true });
    assert.throws(
      () =>
        installMuse({
          env: env(temp),
          platform: 'linux',
          arch: 'x64',
          exec: fakeExec({ bytes: 'wrong' }).exec,
        }),
      /muse checksum mismatch/,
    );
  }),
);

test('muse quota matches tier limits and terminal 402 billing errors only', () => {
  const tier = {
    payload_type: 'task.lifecycle.status',
    payload: { event: { details: { facets: [{ error_kind: 'tier_limit', http_status: 429 }] } } },
  };
  const billing = { payload_type: 'run.terminal.failed', payload: { reason: 'API error 402: pay (billing_error)' } };
  assert.equal(isQuotaFailure(JSON.stringify(tier)), true);
  assert.equal(isQuotaFailure(JSON.stringify(billing)), true);
  assert.equal(isQuotaFailure(JSON.stringify({ ...tier, payload: { event: { details: { facets: null } } } })), false);
  assert.equal(
    isQuotaFailure(
      JSON.stringify({
        ...tier,
        payload: { event: { details: { facets: [{ error_kind: 'rate_limited', http_status: 429 }] } } },
      }),
    ),
    false,
  );
  assert.equal(isQuotaFailure(JSON.stringify({ payload_type: 'run.terminal.failed', payload: {} })), false);
  assert.equal(isQuotaFailure('not json\nHTTP 429'), false);
  assert.equal(isQuotaFailure(undefined), false);
});

test(
  'muse runs read-only with a fresh HOME and the key only on stdin',
  inTemp((temp) => {
    const work = join(temp, 'work');
    mkdirSync(work);
    symlinkSync('/etc/hosts', join(work, 'escape'));
    const { calls, exec } = fakeExec();
    runReview({
      env: env(temp, {
        GH_TOKEN: 'gh-secret',
        GITHUB_TOKEN: 'github-secret',
        CLAUDE_CODE_OAUTH_TOKEN: 'claude-secret',
        HOME: '/old-home',
        MAX_TURNS: '12',
        MUSE_TIMEOUT_MINUTES: '1',
      }),
      platform: 'linux',
      arch: 'x64',
      exec,
      target,
      cwd: work,
    });
    const run = calls.find((call) => call.args[0] === 'exec');
    assert.equal(existsSync(join(work, 'escape')), false);
    for (const flag of ['--disable-write', '--disable-shell', '--disable-web-tools', '--api-key-stdin']) {
      assert.equal(run.args.includes(flag), true);
    }
    assert.equal(run.args.includes('--yolo'), false);
    assert.equal(run.args.includes('--trust-workspace'), false);
    assert.equal(run.args[run.args.indexOf('--max-model-steps') + 1], '12');
    assert.equal(run.options.input, 'dummy-key\n');
    assert.equal(run.options.timeout, 60_000);
    assert.notEqual(run.options.env.HOME, '/old-home');
    for (const key of ['META_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) {
      assert.equal(run.options.env[key], undefined);
    }
    assert.equal(
      JSON.parse(apiCall(calls, '/issues/7/comments').options.input).body,
      '[ai-review-muse-summary] One bug',
    );
    assert.deepEqual(JSON.parse(apiCall(calls, '/pulls/7/reviews').options.input).comments, [
      { path: 'a.js', line: 2, body: '[ai-review-muse] Bug' },
    ]);
  }),
);

test(
  'muse uses its model, instructions and default timeout, with no step limit when empty',
  inTemp((temp) => {
    const clean = `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { text: '{"findings":[]}' } })}\n`;
    const { calls, exec } = fakeExec({ text: clean });
    runReview({
      env: env(temp, { MUSE_MODEL: 'other-model', INSTRUCTIONS: 'Be strict', MAX_TURNS: '' }),
      platform: 'linux',
      arch: 'x64',
      exec,
      target,
      cwd: temp,
    });
    const run = calls.find((call) => call.args[0] === 'exec');
    assert.equal(run.args[run.args.indexOf('--model') + 1], 'other-model');
    assert.equal(run.args.includes('--max-model-steps'), false);
    assert.equal(run.options.timeout, 900_000);
    assert.equal(JSON.parse(MUSE_OUTPUT_SCHEMA).additionalProperties, false);
    assert.equal(apiCall(calls, '/pulls/'), undefined);
  }),
);

test(
  'muse creates its home in the system temp dir without RUNNER_TEMP',
  inTemp((temp) => {
    const clean = `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { text: '{"findings":[]}' } })}\n`;
    const { calls, exec } = fakeExec({ text: clean });
    const fields = env(temp);
    delete fields.RUNNER_TEMP;
    let run;
    try {
      runReview({ env: fields, platform: 'linux', arch: 'x64', exec, target, cwd: temp });
      run = calls.find((call) => call.args[0] === 'exec');
      assert.ok(run.options.env.HOME.startsWith(join(tmpdir(), 'muse-home-')));
    } finally {
      if (run) {
        rmSync(join(run.file, '..'), { recursive: true, force: true });
        rmSync(run.options.env.HOME, { recursive: true, force: true });
      }
    }
  }),
);

test('muse validates its key and timeout before running anything', () => {
  const missing = fakeExec();
  assert.throws(
    () => runReview({ env: env('/unused', { META_API_KEY: '' }), platform: 'linux', arch: 'x64', exec: missing.exec }),
    /META_API_KEY is required/,
  );
  assert.equal(missing.calls.length, 0);
  for (const value of ['0', 'bad']) {
    const invalid = fakeExec();
    assert.throws(
      () =>
        runReview({
          env: env('/unused', { MUSE_TIMEOUT_MINUTES: value }),
          platform: 'linux',
          arch: 'x64',
          exec: invalid.exec,
        }),
      /MUSE_TIMEOUT_MINUTES must be a positive number/,
    );
    assert.equal(invalid.calls.length, 0);
  }
});
