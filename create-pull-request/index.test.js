import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

// Runs the action with the real git on a local remote. `change` edits the files of the job.
// The fake gh logs its arguments and input, and answers with the open PR or a new one.
function run({ change, env: extra, open = '[]', prepare } = {}) {
  let git;
  const env = {
    INPUT_BRANCH: 'auto/x',
    INPUT_ADD_PATHS: 'app\nold.txt\n',
    INPUT_COMMIT_MESSAGE: 'chore: update x\n\nBy a job.\n',
    INPUT_TITLE: 'chore: update x',
    INPUT_BODY: 'Text with `code`.',
    INPUT_LABELS: 'one\ntwo words\n',
    INPUT_GITHUB_TOKEN: 'token',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_NAME: 'main',
    GITHUB_REPOSITORY: 'me/repo',
    GITHUB_REPOSITORY_OWNER: 'me',
    GITHUB_ACTOR: 'me',
    GITHUB_ACTOR_ID: '1',
    ...extra,
  };
  const result = runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    env,
    setup(path) {
      env.GITHUB_SERVER_URL = `file://${path('')}`;
      env.GITHUB_OUTPUT = path('output');
      writeFileSync(path('log'), '');
      const config = { GIT_CONFIG_GLOBAL: path('gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
      writeFileSync(path('gitconfig'), '[user]\nname = t\nemail = t@example.com\n[init]\ndefaultBranch = main\n');
      git = (...args) =>
        execFileSync('git', ['-C', path('repo'), ...args], {
          encoding: 'utf8',
          env: { ...process.env, ...config },
        }).trim();
      git('init', '--quiet');
      mkdirSync(path('repo/app'));
      for (const file of ['app/a', 'old.txt', 'other']) writeFileSync(path(`repo/${file}`), 'before');
      git('add', '.');
      git('commit', '--quiet', '-m', 'first');
      git('init', '--quiet', '--bare', path('me/repo'));
      git('remote', 'add', 'origin', path('me/repo'));
      git('push', '--quiet', 'origin', 'main');
      prepare?.({ git, path });
      change?.(path);
      writeFileSync(
        path('bin/gh'),
        `#!${process.execPath}
if (process.env.GH_TOKEN !== 'token') process.exit(1);
const [, , method, url, input] = process.argv.slice(2);
const body = input ? ' ' + require('node:fs').readFileSync(0, 'utf8') : '';
require('node:fs').appendFileSync('${path('log')}', method + ' ' + url + body + '\\n');
console.log(method === 'GET' ? '${open}' : '{"number":8}');
`,
        { mode: 0o755 },
      );
    },
  });
  return { ...result, git };
}

const edit = (path) => {
  writeFileSync(path('repo/app/a'), 'after');
  writeFileSync(path('repo/app/new'), 'new');
  writeFileSync(path('repo/other'), 'after');
  execFileSync('rm', [path('repo/old.txt')]);
};
const lookup = 'GET repos/me/repo/pulls?state=open&base=main&head=me%3Aauto%2Fx';
const text = '"title":"chore: update x","body":"Text with `code`."';
const labels = 'POST repos/me/repo/issues/8/labels {"labels":["one","two words"]}';

test('commits only the given paths and creates a PR', () => {
  const { status, stderr, log, read, git } = run({ change: edit });
  assert.equal(status, 0, stderr);
  assert.equal(read('output'), 'operation=created\nnumber=8\n');
  assert.deepEqual(log, [lookup, `POST repos/me/repo/pulls {${text},"base":"main","head":"auto/x"}`, labels]);
  git('fetch', '--quiet', 'origin', 'auto/x');
  assert.equal(git('diff', '--name-status', 'HEAD', 'FETCH_HEAD'), 'M\tapp/a\nA\tapp/new\nD\told.txt');
  assert.equal(
    git('log', '-1', '--format=%P|%an|%ae|%cn|%ce|%B', 'FETCH_HEAD'),
    [
      git('rev-parse', 'HEAD'),
      'me|1+me@users.noreply.github.com',
      'github-actions[bot]|41898282+github-actions[bot]@users.noreply.github.com',
      'chore: update x\n\nBy a job.',
    ].join('|'),
  );
  // The job keeps its files, its index and its branch.
  assert.equal(git('status', '--short'), 'M app/a\n D old.txt\n M other\n?? app/new');
  assert.equal(git('branch', '--show-current'), 'main');
  assert.doesNotMatch(git('config', '--list'), /extraheader/);
});

test('does nothing without changes', () => {
  const { status, log, read, git } = run({ change: (path) => writeFileSync(path('repo/other'), 'after') });
  assert.equal(status, 0);
  assert.equal(read('output'), 'operation=none\nnumber=\n');
  assert.deepEqual(log, ['']);
  assert.equal(git('ls-remote', 'origin', 'auto/x'), '');
});

test('deletes an outdated branch without changes, which closes its PR', () => {
  const { status, stderr, read, git } = run({ prepare: ({ git }) => git('push', '--quiet', 'origin', 'HEAD:auto/x') });
  assert.equal(status, 0, stderr);
  assert.equal(read('output'), 'operation=closed\nnumber=\n');
  assert.equal(git('ls-remote', 'origin', 'auto/x'), '');
});

test('replaces an old branch and updates its PR', () => {
  const { status, stderr, log, read, git } = run({
    change: edit,
    open: '[{"number":8}]',
    prepare({ git }) {
      git('commit', '--quiet', '--allow-empty', '-m', 'old update');
      git('push', '--quiet', 'origin', 'HEAD:auto/x');
      git('reset', '--quiet', '--hard', 'HEAD~1');
    },
  });
  assert.equal(status, 0, stderr);
  assert.equal(read('output'), 'operation=updated\nnumber=8\n');
  assert.deepEqual(log, [lookup, `PATCH repos/me/repo/pulls/8 {${text}}`, labels]);
  git('fetch', '--quiet', 'origin', 'auto/x');
  assert.equal(git('rev-parse', 'FETCH_HEAD~1'), git('rev-parse', 'HEAD'));
});

test('keeps a branch that already has the changes', () => {
  let before;
  const { status, stderr, read, git, log } = run({
    change: edit,
    open: '[{"number":8}]',
    env: { INPUT_LABELS: '' },
    prepare({ git, path }) {
      edit(path);
      git('add', 'app', 'old.txt');
      git('commit', '--quiet', '-m', 'same');
      git('push', '--quiet', 'origin', 'HEAD:auto/x');
      before = git('rev-parse', 'HEAD');
      git('reset', '--quiet', '--hard', 'HEAD~1');
    },
  });
  assert.equal(status, 0, stderr);
  assert.equal(read('output'), 'operation=unchanged\nnumber=8\n');
  assert.equal(log.length, 2);
  assert.match(git('ls-remote', 'origin', 'auto/x'), new RegExp(`^${before}`));
});

for (const [name, env, message] of [
  ['a tag', { GITHUB_REF: 'refs/tags/main' }, /Run this action on a branch/],
  ['the base as the branch', { INPUT_BRANCH: 'main' }, /must differ/],
  ['a bad branch name', { INPUT_BRANCH: 'a..b' }, /not a valid branch name/],
  ['an unknown path', { INPUT_ADD_PATHS: 'missing' }, /did not match any files/],
]) {
  test(`rejects ${name} before it writes anything`, () => {
    const { status, stderr, log, git } = run({ change: edit, env });
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.deepEqual(log, ['']);
    assert.equal(git('ls-remote', '--heads', 'origin').split('\n').length, 1);
  });
}
