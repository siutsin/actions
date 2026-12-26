import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const script = join(import.meta.dirname, 'index.js');
const [, version] = readFileSync(script, 'utf8').match(/MISE_VERSION = '(.+)'/);
const file = `mise-v${version}-linux-${process.arch}`;
const downloads = [
  `gh release download v${version} --pattern ${file} --dir /temp --clobber --repo jdx/mise`,
  `gh attestation verify /temp/${file} --source-ref refs/tags/v${version} --repo jdx/mise`,
];

// The fake mise logs its arguments and then runs the shell code in `end`.
const run = ({ installArgs = '', end = 'exit 0', verified, prepare, env } = {}) =>
  runOnFakeRunner(script, {
    verified,
    env: { INPUT_INSTALL_ARGS: installArgs, INPUT_GITHUB_TOKEN: 'token', ...env },
    setup: (path) => {
      writeFileSync(path('release'), `#!/bin/sh\necho "mise $*" >> '${path('log')}'\n${end}\n`);
      prepare?.(path);
    },
  });

for (const [name, installArgs, want] of [
  ['all tools', '', 'mise install'],
  ['one line', 'node  npm:x', 'mise install node npm:x'],
  ['several lines', 'node\nnpm:x\n', 'mise install node npm:x'],
  ['a flag', '--locked', 'mise install --locked'],
]) {
  test(`installs ${name}`, () => {
    const { status, log, read } = run({ installArgs });
    assert.equal(status, 0);
    assert.deepEqual(log, [...downloads, want]);
    assert.equal(read('github-path'), '/home/.local/bin\n/home/.local/share/mise/shims\n');
  });
}

test('installs another version of mise', () => {
  const { log } = run({ env: { INPUT_VERSION: '2026.1.0' } });
  assert.match(log[0], /^gh release download v2026\.1\.0 --pattern mise-v2026\.1\.0-linux-/);
});

test('lets install hooks use mise, the shims and the token', () => {
  const { read } = run({
    end: 'echo "$PATH" > "$HOME/env"; command -v mise >> "$HOME/env"; echo "$GITHUB_TOKEN" >> "$HOME/env"',
  });
  const [path, mise, token] = read('home/env').split('\n');
  assert.match(path, /^\/home\/\.local\/share\/mise\/shims:\/home\/\.local\/bin:/);
  assert.equal(mise, '/home/.local/bin/mise');
  assert.equal(token, 'token');
});

test('uses the token for the download, and leaves GH_TOKEN of the job to install hooks', () => {
  for (const [env, want] of [
    [{}, ''],
    [{ GH_TOKEN: 'own' }, 'own'],
  ]) {
    const { read } = run({ env, end: 'echo "$GH_TOKEN" > "$HOME/hook-token"' });
    assert.equal(read('gh-token'), 'token\n');
    assert.equal(read('home/hook-token'), `${want}\n`);
  }
});

test('hides the runtime token of the runner from install scripts', () => {
  const { read } = run({ env: { ACTIONS_RUNTIME_TOKEN: 'secret' }, end: 'env > "$HOME/env"' });
  assert.doesNotMatch(read('home/env'), /ACTIONS_RUNTIME_TOKEN|secret/);
});

test('replaces a symlink and not its target', () => {
  const { status, read } = run({
    prepare: (path) => {
      mkdirSync(path('home/.local/bin'), { recursive: true });
      writeFileSync(path('other'), 'other');
      symlinkSync(path('other'), path('home/.local/bin/mise'));
    },
  });
  assert.equal(status, 0);
  assert.equal(read('other'), 'other');
});

test('does not run a file with a bad signature', () => {
  const { status, log, read } = run({ verified: false });
  assert.equal(status, 1);
  assert.deepEqual(log, downloads);
  assert.equal(read('github-path'), null);
});

test('fails if mise fails', () => {
  assert.equal(run({ end: 'exit 3' }).status, 1);
});
