import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const date = new Date().toISOString().slice(0, 10);
const old = '## [1.0.0](x) (2026-01-01)\n\nOld.';
const notes = `## [1.0.1](https://github.com/me/repo/compare/v1.0.0...v1.0.1) (${date})\n\n\n### Bug Fixes\n\n* a ([aaaaaaa](https://github.com/me/repo/commit/aaaaaaaa))`;
const body = `${notes}\n\n---\nMerge this PR to release \`v1.0.1\`.`;
const tag = (name, sha = 'old') => ({ ref: `refs/tags/${name}`, object: { sha } });
const pr = (fields) => ({
  number: 7,
  body,
  labels: [{ name: 'autorelease: pending' }],
  head: { repo: { full_name: 'me/repo' } },
  ...fields,
});
const merged = pr({ merged_at: 'now', merge_commit_sha: 'merge' });
const pulls = 'pulls?base=main&head=me%3Aautomated%2Frelease';
const closed = `GET ${pulls}&state=closed&sort=updated&direction=desc&per_page=100`;
const open = `GET ${pulls}&state=open`;

// The fake gh logs each write with its input, and answers a read from `answers`.
function run({ answers, env, fail = 'none' } = {}) {
  const replies = {
    'GET ': { default_branch: 'main' },
    'GET git/matching-refs/tags/v?per_page=100': [
      [tag('v0.9.0'), tag('v1.0.0')],
      [tag('v1.0.0-rc.1'), tag('vnext')],
    ],
    [closed]: [],
    [open]: [],
    'GET commits/main': { sha: 'head', commit: { tree: { sha: 'tree' } } },
    'GET compare/v1.0.0...head?per_page=100': [
      { commits: [{ sha: 'aaaaaaaa', commit: { message: 'fix: a' } }] },
      { commits: [{ sha: 'bbbbbbbb', commit: { message: 'chore: b' } }] },
    ],
    'GET compare/v1.0.1...head?per_page=100': [{ commits: [] }],
    'GET contents/CHANGELOG.md?ref=head': `# Changelog\n\n${old}\n`,
    'GET contents/CHANGELOG.md?ref=merge': `# Changelog\n\n${notes}\n\n${old}\n`,
    'GET git/matching-refs/heads/automated/release': [[{ ref: 'refs/heads/automated/release-2' }]],
    'POST git/trees': { sha: 'new-tree' },
    'POST git/commits': { sha: 'new-commit' },
    'POST pulls': { number: 8 },
    ...answers,
  };
  const inputs = {
    INPUT_TAG_PREFIX: 'v',
    INPUT_RELEASE_NAME: '{tag}',
    INPUT_TITLE: 'chore: release {tag}',
    INPUT_BRANCH: 'automated/release',
    INPUT_CHANGELOG: 'CHANGELOG.md',
    INPUT_SECTIONS: 'feat=Features\nfix=Bug Fixes\n',
    INPUT_PENDING_LABEL: 'autorelease: pending',
    INPUT_TAGGED_LABEL: 'autorelease: tagged',
    INPUT_GITHUB_TOKEN: 'token',
    GITHUB_REPOSITORY: 'me/repo',
    GITHUB_SERVER_URL: 'https://github.com',
    ...env,
  };
  const result = runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    env: inputs,
    setup(path) {
      inputs.GITHUB_OUTPUT = path('output');
      writeFileSync(path('log'), '');
      writeFileSync(path('replies.json'), JSON.stringify(replies));
      writeFileSync(
        path('bin/gh'),
        `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
if (process.env.GH_TOKEN !== 'token') process.exit(1);
const args = process.argv.slice(2);
const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
const key = method + ' ' + args.find((arg) => arg.startsWith('repos/me/repo')).slice('repos/me/repo/'.length);
if (method !== 'GET') appendFileSync('${path('log')}', key + (args.includes('--input') ? ' ' + readFileSync(0, 'utf8') : '') + '\\n');
if (key.startsWith(${JSON.stringify(fail)})) process.exit(1);
const reply = JSON.parse(readFileSync('${path('replies.json')}', 'utf8'))[key];
if (reply === undefined && method === 'GET') throw new Error('No answer for ' + key);
console.log(args.includes('--header') ? reply.trimEnd() : JSON.stringify(reply ?? {}));
`,
        { mode: 0o755 },
      );
    },
  });
  return { ...result, output: result.read('output') };
}

const write = (key, input) => `${key} ${JSON.stringify(input)}`;
const commit = [
  write('POST git/trees', {
    base_tree: 'tree',
    tree: [{ path: 'CHANGELOG.md', mode: '100644', type: 'blob', content: `# Changelog\n\n${notes}\n\n${old}\n` }],
  }),
  write('POST git/commits', { message: 'chore: release v1.0.1', tree: 'new-tree', parents: ['head'] }),
];
const addLabel = (number) => write(`POST issues/${number}/labels`, { labels: ['autorelease: pending'] });
const released = [
  write('POST releases', { tag_name: 'v1.0.1', target_commitish: 'merge', name: 'v1.0.1', body: notes }),
  write('POST issues/7/labels', { labels: ['autorelease: tagged'] }),
  'DELETE issues/7/labels/autorelease%3A%20pending',
];
const releaseOutput = 'release_created=true\ntag_name=v1.0.1\nversion=1.0.1\n';

test('creates a PR with one commit on a new branch', () => {
  const { status, stderr, log, output } = run();
  assert.equal(status, 0, stderr);
  assert.deepEqual(log, [
    ...commit,
    write('POST git/refs', { ref: 'refs/heads/automated/release', sha: 'new-commit' }),
    write('POST pulls', { title: 'chore: release v1.0.1', body, base: 'main', head: 'automated/release' }),
    addLabel(8),
  ]);
  assert.equal(output, 'pr_number=8\n');
});

const branch = { 'GET git/matching-refs/heads/automated/release': [[{ ref: 'refs/heads/automated/release' }]] };
const move = write('PATCH git/refs/heads/automated/release', { sha: 'new-commit', force: true });

test('updates an open PR and its branch', () => {
  const { status, stderr, log, output } = run({ answers: { ...branch, [open]: [pr({ body: 'old' })] } });
  assert.equal(status, 0, stderr);
  assert.deepEqual(log, [...commit, move, write('PATCH pulls/7', { title: 'chore: release v1.0.1', body })]);
  assert.equal(output, 'pr_number=7\n');
});

test('leaves a PR with the same text as it is', () => {
  const { status, log, output } = run({ answers: { [open]: [pr()] } });
  assert.equal(status, 0);
  assert.deepEqual(log, ['']);
  assert.equal(output, 'pr_number=7\n');
});

test('adds a missing label to an open PR', () => {
  assert.deepEqual(run({ answers: { [open]: [pr({ labels: [] })] } }).log, [addLabel(7)]);
});

test('does nothing without a commit to release', () => {
  const { status, log, output } = run({ answers: { 'GET compare/v1.0.0...head?per_page=100': [{ commits: [] }] } });
  assert.equal(status, 0);
  assert.deepEqual(log, ['']);
  assert.equal(output, null);
});

test('releases a merged PR and then looks for newer commits', () => {
  const { status, stderr, log, output } = run({ answers: { [closed]: [merged] } });
  assert.equal(status, 0, stderr);
  assert.deepEqual(log, released);
  assert.equal(output, releaseOutput);
});

test('succeeds after a release even if the next PR fails', () => {
  const { status, log, output } = run({ answers: { [closed]: [merged] }, fail: 'GET compare/' });
  assert.equal(status, 0);
  assert.deepEqual(log, released);
  assert.equal(output, releaseOutput);
});

test('fails if there is no release and the PR fails', () => {
  assert.equal(run({ fail: 'GET compare/' }).status, 1);
});

test('ignores other closed PRs', () => {
  const others = [
    pr({ merged_at: null }),
    pr({ merged_at: 'now', labels: [{ name: 'autorelease: tagged' }] }),
    { ...merged, head: { repo: { full_name: 'other/repo' } } },
    { ...merged, head: { repo: null } },
  ];
  const { status, log } = run({ answers: { [closed]: others, [open]: [pr()] } });
  assert.equal(status, 0);
  assert.deepEqual(log, ['']);
});

test('keeps the pending label if the release fails', () => {
  const { status, log, output } = run({ answers: { [closed]: [merged] }, fail: 'POST releases' });
  assert.equal(status, 1);
  assert.deepEqual(log, released.slice(0, 1));
  assert.equal(output, null);
});

const tagged = (sha) => ({
  [closed]: [merged],
  'GET git/matching-refs/tags/v?per_page=100': [[tag('v1.0.0'), tag('v1.0.1', sha)]],
});

test('completes a release that an earlier run created', () => {
  const { status, stderr, log, output } = run({ answers: tagged('merge') });
  assert.equal(status, 0, stderr);
  assert.deepEqual(log, released.slice(1));
  assert.equal(output, releaseOutput);
});

test('uses the names and the prefix of the inputs', () => {
  const { status, stderr, log, output } = run({
    env: { INPUT_TAG_PREFIX: 'app-', INPUT_RELEASE_NAME: 'app: v{version}', INPUT_TITLE: 'chore: app {version}' },
    answers: {
      [closed]: [merged],
      'GET git/matching-refs/tags/app-?per_page=100': [[tag('app-1.0.0')]],
      'GET compare/app-1.0.1...head?per_page=100': [{ commits: [{ sha: 'cccccccc', commit: { message: 'feat: c' } }] }],
    },
  });
  assert.equal(status, 0, stderr);
  assert.match(log[0], /"tag_name":"app-1\.0\.1","target_commitish":"merge","name":"app: v1\.0\.1"/);
  assert(log.some((line) => line.startsWith('POST pulls {"title":"chore: app 1.1.0"')));
  assert.match(output, /tag_name=app-1\.0\.1\n/);
});

for (const [name, options, message] of [
  ['the default branch as its branch', { env: { INPUT_BRANCH: 'main' } }, /must differ from the default branch/],
  [
    'a repository without a tag',
    { answers: { 'GET git/matching-refs/tags/v?per_page=100': [[]] } },
    /Create the first tag by hand, for example v0\.1\.0/,
  ],
  ['a tag on another commit', { answers: tagged('other') }, /v1\.0\.1 already exists for another commit than #7/],
  [
    'a version that is older than the last tag',
    { answers: { ...tagged(), 'GET git/matching-refs/tags/v?per_page=100': [[tag('v2.0.0')]] } },
    /v1\.0\.1 is older than v2\.0\.0/,
  ],
  [
    'a forced version that is not newer',
    {
      answers: {
        'GET compare/v1.0.0...head?per_page=100': [
          { commits: [{ sha: 'a', commit: { message: 'fix: a\n\nRelease-As: 1.0.0' } }] },
        ],
      },
    },
    /v1\.0\.0 is not newer than v1\.0\.0/,
  ],
]) {
  test(`rejects ${name} before it changes anything`, () => {
    const { status, stderr, log, output } = run(options);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.deepEqual(log, ['']);
    assert.equal(output, null);
  });
}
