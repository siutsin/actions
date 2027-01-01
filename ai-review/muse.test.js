import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  installMuse,
  isQuotaFailure,
  MUSE_IMAGE,
  MUSE_OUTPUT_SCHEMA,
  MUSE_VERSION,
  releaseTarget,
  runReview,
} from './muse.js';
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

function fakeExec({
  bytes = 'fake-binary',
  text = output,
  failRun = false,
  failRm = false,
  threads = [],
  head = 'abc',
  draft = false,
  fail,
  agents = { mergeBase: 'blob', abc: 'blob' },
  agentsError,
} = {}) {
  const calls = [];
  const exec = (file, args, options = {}) => {
    calls.push({ file, args, options });
    if (file === 'curl') {
      writeFileSync(args[args.indexOf('--output') + 1], bytes);
      return '';
    }
    if (file === 'docker' && args[0] === 'run') {
      if (failRun) throw Object.assign(new Error('docker run timed out'), { stdout: 'partial\n' });
      return text;
    }
    if (file === 'docker' && args[0] === 'rm') {
      if (failRm) throw new Error('docker rm failed');
      return '';
    }
    if (file === 'gh' && args[0] === 'pr') return 'the diff';
    if (file === 'gh') {
      const path = args[1];
      if (path.includes('/contents/')) {
        if (agentsError) throw Object.assign(new Error('gh contents failed'), { stderr: agentsError });
        const sha = agents[path.split('?ref=')[1]];
        if (!sha) throw Object.assign(new Error('gh contents'), { stderr: 'gh: Not Found (HTTP 404)\n' });
        return JSON.stringify({ sha });
      }
      const compare = path.includes('/compare/');
      if (compare) {
        if (fail === 'compare') throw new Error('gh compare failed');
        assert.equal(path, 'repos/me/repo/compare/tip...abc');
        return JSON.stringify({ merge_base_commit: { sha: 'mergeBase' } });
      }
      const body = options.input ? JSON.parse(options.input) : {};
      const step =
        path === 'graphql'
          ? 'threads'
          : path.includes('/issues/')
            ? 'summary'
            : path.endsWith('/reviews')
              ? body.event === 'COMMENT'
                ? 'inline'
                : 'verdict'
              : 'head';
      if (step === fail) throw new Error(`gh ${step} failed`);
      if (step === 'head') return JSON.stringify({ head: { sha: head }, base: { sha: 'tip' }, draft });
      if (step === 'threads') {
        const reviewThreads = { pageInfo: { hasNextPage: false }, nodes: threads };
        return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads } } } });
      }
      return '{}';
    }
    return text;
  };
  return { calls, exec };
}
const dockerRun = (calls) => calls.find((call) => call.file === 'docker' && call.args[0] === 'run');
const museArgs = (run) => run.args.slice(run.args.indexOf('/usr/local/bin/muse') + 1);
const flagValues = (args, flag) => args.filter((_, index) => args[index - 1] === flag);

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
  'muse runs confined in a pinned container with the key only on stdin',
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
        MAX_TURNS: '12',
        MUSE_TIMEOUT_MINUTES: '1',
      }),
      platform: 'linux',
      arch: 'x64',
      exec,
      target,
      cwd: work,
    });
    const run = dockerRun(calls);
    const inner = museArgs(run);
    assert.equal(existsSync(join(work, 'escape')), false);
    // No unconfined path: the binary never runs directly on the host.
    assert.equal(
      calls.find((call) => call.args[0] === 'exec'),
      undefined,
    );
    assert.match(MUSE_IMAGE, /^docker\.io\/library\/debian:trixie-slim@sha256:[0-9a-f]{64}$/);
    assert.equal(run.args.includes(MUSE_IMAGE), true);
    assert.equal(run.args.includes('--rm'), true);
    assert.equal(run.args.includes('-i'), true);
    assert.equal(run.args[run.args.indexOf('--cap-drop') + 1], 'ALL');
    assert.equal(run.args[run.args.indexOf('--security-opt') + 1], 'no-new-privileges:true');
    assert.equal(run.args[run.args.indexOf('--user') + 1], '1000:1000');
    assert.equal(run.args[run.args.indexOf('--workdir') + 1], '/workspace');
    assert.match(run.args[run.args.indexOf('--name') + 1], /^ai-review-muse-/);
    const volumes = flagValues(run.args, '--volume');
    assert.equal(
      volumes.some((volume) => volume.endsWith('/muse-x86-linux:/usr/local/bin/muse:ro')),
      true,
    );
    assert.equal(volumes.includes(`${work}:/workspace:ro`), true);
    assert.equal(
      volumes.some((volume) => volume.endsWith(':/workspace/.git:ro')),
      true,
    );
    assert.equal(
      volumes.some((volume) => volume.endsWith(':/prompt:ro')),
      true,
    );
    assert.equal(volumes.includes('/etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro'), true);
    assert.equal(
      volumes.some((volume) => volume.includes('docker.sock')),
      false,
    );
    assert.deepEqual(flagValues(run.args, '--env').sort(), [
      'HOME=/tmp/ai-review-muse-home',
      'SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt',
      'TBH_CREDENTIAL_BACKEND=file',
    ]);
    assert.equal(run.options.env, undefined);
    for (const flag of ['--disable-write', '--disable-shell', '--disable-web-tools', '--api-key-stdin']) {
      assert.equal(inner.includes(flag), true);
    }
    assert.equal(run.args.includes('--yolo'), false);
    assert.equal(run.args.includes('--trust-workspace'), false);
    assert.equal(inner[inner.indexOf('--max-model-steps') + 1], '12');
    assert.equal(inner[inner.indexOf('--prompt-file') + 1], '/prompt/prompt.txt');
    assert.equal(inner[inner.indexOf('--output-schema') + 1], '/prompt/schema.json');
    assert.deepEqual(inner.slice(inner.indexOf('--model'), inner.indexOf('--model') + 4), [
      '--model',
      'muse-ember-1.1',
      '--reasoning-effort',
      'max',
    ]);
    assert.equal(run.options.input, 'dummy-key\n');
    assert.equal(run.options.timeout, 60_000);
    assert.equal(run.options.killSignal, 'SIGKILL');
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
  'muse makes prompt and git-shadow mounts readable by container uid 1000',
  inTemp((temp) => {
    const { calls, exec } = fakeExec();
    runReview({ env: env(temp), platform: 'linux', arch: 'x64', exec, target, cwd: temp });
    const volumes = flagValues(dockerRun(calls).args, '--volume');
    const source = (dest) => volumes.find((volume) => volume.endsWith(`:${dest}:ro`)).split(':')[0];
    const promptDir = source('/prompt');
    const gitShadow = source('/workspace/.git');
    assert.equal(statSync(promptDir).mode & 0o777, 0o755);
    assert.equal(statSync(gitShadow).mode & 0o777, 0o755);
    assert.equal(statSync(join(promptDir, 'prompt.txt')).mode & 0o777, 0o644);
    assert.equal(statSync(join(promptDir, 'schema.json')).mode & 0o777, 0o644);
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
    const inner = museArgs(dockerRun(calls));
    assert.equal(inner[inner.indexOf('--model') + 1], 'other-model');
    assert.equal(inner.includes('--max-model-steps'), false);
    assert.equal(dockerRun(calls).options.timeout, 1_800_000);
    assert.equal(dockerRun(calls).options.killSignal, 'SIGKILL');
    assert.equal(JSON.parse(MUSE_OUTPUT_SCHEMA).additionalProperties, false);
    assert.equal(apiCall(calls, '/pulls/'), undefined);
  }),
);

test(
  'muse creates prompt and git-shadow dirs in the system temp dir without RUNNER_TEMP',
  inTemp((temp) => {
    const clean = `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { text: '{"findings":[]}' } })}\n`;
    const { calls, exec } = fakeExec({ text: clean });
    const fields = env(temp);
    delete fields.RUNNER_TEMP;
    let dirs = [];
    try {
      runReview({ env: fields, platform: 'linux', arch: 'x64', exec, target, cwd: temp });
      const volumes = flagValues(dockerRun(calls).args, '--volume');
      const source = (dest) => volumes.find((volume) => volume.endsWith(`:${dest}:ro`)).split(':')[0];
      assert.ok(source('/prompt').startsWith(join(tmpdir(), 'muse-prompt-')));
      assert.ok(source('/workspace/.git').startsWith(join(tmpdir(), 'muse-git-')));
      dirs = [source('/prompt'), source('/workspace/.git'), join(source('/usr/local/bin/muse'), '..')];
    } finally {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
  }),
);

test(
  'muse force-removes its container when the run fails, and still reports the failure',
  inTemp((temp) => {
    for (const failRm of [false, true]) {
      const { calls, exec } = fakeExec({ failRun: true, failRm });
      assert.throws(
        () => runReview({ env: env(temp), platform: 'linux', arch: 'x64', exec, target, cwd: temp }),
        /docker run timed out/,
      );
      const run = dockerRun(calls);
      const rm = calls.find((call) => call.file === 'docker' && call.args[0] === 'rm');
      assert.deepEqual(rm.args, ['rm', '-f', run.args[run.args.indexOf('--name') + 1]]);
      assert.equal(apiCall(calls, '/issues/'), undefined);
    }
  }),
);

for (const [name, value, model, effort] of [
  ['unset', undefined, 'muse-ember-1.1', 'max'],
  ['empty', '', 'muse-ember-1.1', 'max'],
  ['explicit Ember 1.1', 'muse-ember-1.1', 'muse-ember-1.1', 'max'],
  ['explicit Spark 1.3', 'muse-spark-1.3', 'muse-spark-1.3', undefined],
]) {
  test(
    `muse model and effort arguments: ${name}`,
    inTemp((temp) => {
      const { calls, exec } = fakeExec();
      runReview({ env: env(temp, { MUSE_MODEL: value }), platform: 'linux', arch: 'x64', exec, target, cwd: temp });
      const inner = museArgs(dockerRun(calls));
      assert.equal(inner[inner.indexOf('--model') + 1], model);
      assert.deepEqual(flagValues(inner, '--reasoning-effort'), effort ? [effort] : []);
    }),
  );
}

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

const completed = (findings) =>
  `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { text: JSON.stringify({ summary: 's', findings }) } })}\n`;
const thread = ({ resolved = false, oid = 'abc', type = 'Bot' } = {}) => ({
  isResolved: resolved,
  comments: {
    nodes: [
      {
        author: { __typename: type, login: 'github-actions' },
        body: '[ai-review-muse] Bug',
        path: 'a.js',
        line: 2,
        originalCommit: { oid },
      },
    ],
  },
});
const valid = { path: 'a.js', line: 2, body: 'Bug' };
const invalid = { path: 'a.js', line: 0, body: 'Bad line' };
const clean = completed([]);
const dirty = completed([valid]);
const ignored = [thread({ resolved: true }), thread({ oid: 'old' }), thread({ type: 'User' })];

const verdictCases = [
  { name: 'clean exact head', fake: { text: clean }, event: 'APPROVE' },
  { name: 'resolved, old-head and human threads', fake: { text: clean, threads: ignored }, event: 'APPROVE' },
  { name: 'valid findings', fake: { text: dirty }, event: 'REQUEST_CHANGES' },
  { name: 'clean run, open muse thread', fake: { text: clean, threads: [thread()] }, event: 'REQUEST_CHANGES' },
  {
    name: 'inline POST fails',
    fake: { text: dirty, fail: 'inline' },
    event: 'REQUEST_CHANGES',
    error: /inline review/,
  },
  {
    name: 'valid and invalid findings',
    fake: { text: completed([valid, invalid]) },
    event: 'REQUEST_CHANGES',
    error: /inline review/,
  },
  {
    name: 'summary POST fails, valid findings',
    fake: { text: dirty, fail: 'summary' },
    event: 'REQUEST_CHANGES',
    error: /gh summary failed/,
  },
  { name: 'invalid findings only', fake: { text: completed([invalid]) }, error: /inline review/ },
  { name: 'quota or Docker error', fake: { failRun: true }, error: /docker run/ },
  { name: 'bad output', fake: { text: 'nonsense' }, error: /valid review JSON/ },
  { name: 'thread read fails', fake: { text: clean, fail: 'threads' }, error: /gh threads failed/ },
  { name: 'head read fails', fake: { text: clean, fail: 'head' }, error: /gh head failed/ },
  { name: 'summary POST fails, clean', fake: { text: clean, fail: 'summary' }, error: /gh summary failed/ },
  { name: 'head moved, clean', fake: { text: clean, head: 'new' } },
  { name: 'head moved, findings', fake: { text: dirty, head: 'new' } },
  { name: 'draft, clean', fake: { text: clean, draft: true } },
  { name: 'draft, findings', fake: { text: dirty, draft: true } },
  { name: 'AGENTS.md differs, clean', fake: { text: clean, agents: { mergeBase: 'one', tip: 'two', abc: 'two' } } },
  { name: 'AGENTS.md differs, findings', fake: { text: dirty, agents: { mergeBase: 'one', tip: 'two', abc: 'two' } } },
  {
    name: 'AGENTS.md changed on the base branch only',
    fake: { text: clean, agents: { mergeBase: 'one', tip: 'two', abc: 'one' } },
    event: 'APPROVE',
  },
  { name: 'compare fails', fake: { text: clean, fail: 'compare' }, error: /gh compare failed/ },
  { name: 'AGENTS.md added at head', fake: { text: clean, agents: { abc: 'two' } } },
  { name: 'AGENTS.md deleted at head', fake: { text: clean, agents: { mergeBase: 'one' } } },
  { name: 'AGENTS.md absent at both', fake: { text: clean, agents: {} }, event: 'APPROVE' },
  {
    name: 'contents read fails',
    fake: { text: clean, agentsError: 'gh: Server Error (HTTP 500)' },
    error: /gh contents failed/,
  },
  {
    name: 'contents ref unknown',
    fake: { text: clean, agentsError: 'gh: No commit found for the ref abc (HTTP 404)' },
    error: /gh contents failed/,
  },
  {
    name: 'verdict POST fails',
    fake: { text: clean, fail: 'verdict' },
    event: 'APPROVE',
    error: /gh verdict failed/,
  },
];
const verdictPosts = (calls) =>
  calls
    .filter((call) => call.args[1]?.endsWith('/pulls/7/reviews'))
    .map((call) => JSON.parse(call.options.input))
    .filter((body) => body.event !== 'COMMENT');

for (const { name, fake, event, error } of verdictCases) {
  test(
    `muse verdict: ${name}`,
    inTemp((temp) => {
      const { calls, exec } = fakeExec(fake);
      const run = () =>
        runReview({
          env: env(temp, { MUSE_REVIEW_VERDICT: 'true' }),
          platform: 'linux',
          arch: 'x64',
          exec,
          target,
          cwd: temp,
        });
      if (error) assert.throws(run, error);
      else run();
      assert.deepEqual(
        verdictPosts(calls).map((body) => [body.event, body.commit_id, Boolean(body.body)]),
        event ? [[event, 'abc', true]] : [],
      );
    }),
  );
}

test(
  'muse verdict is off unless the input is exactly true',
  inTemp((temp) => {
    for (const value of [undefined, 'false', 'TRUE']) {
      const { calls, exec } = fakeExec({ text: clean });
      runReview({
        env: env(temp, { MUSE_REVIEW_VERDICT: value }),
        platform: 'linux',
        arch: 'x64',
        exec,
        target,
        cwd: temp,
      });
      assert.deepEqual(
        calls.filter((call) => call.file === 'gh').map((call) => call.args[1]),
        ['diff', 'repos/me/repo/issues/7/comments'],
      );
    }
  }),
);
