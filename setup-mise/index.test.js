import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const file = `mise-v1.2.3-linux-${process.arch}`;
const downloads = [
  `gh release download v1.2.3 --pattern ${file} --dir /temp --clobber --repo jdx/mise`,
  `gh attestation verify /temp/${file} --source-ref refs/tags/v1.2.3 --repo jdx/mise`,
];

const run = (installArgs, { exit = 0, verified } = {}) =>
  runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    verified,
    env: { MISE_VERSION: '1.2.3', INSTALL_ARGS: installArgs },
    setup: (path) => writeFileSync(path('release'), `#!/bin/sh\necho "mise $*" >> '${path('log')}'\nexit ${exit}\n`),
  });

for (const [name, installArgs, want] of [
  ['all tools', '', 'mise install'],
  ['one line', 'node  npm:x', 'mise install node npm:x'],
  ['several lines', 'node\nnpm:x\n', 'mise install node npm:x'],
  ['a flag', '--locked', 'mise install --locked'],
]) {
  test(`installs ${name}`, () => {
    const { status, log, read } = run(installArgs);
    assert.equal(status, 0);
    assert.deepEqual(log, [...downloads, want]);
    assert.equal(read('github-path'), '/home/.local/bin\n/home/.local/share/mise/shims\n');
  });
}

test('does not run a file with a bad signature', () => {
  const { status, log, read } = run('', { verified: false });
  assert.equal(status, 1);
  assert.deepEqual(log, downloads);
  assert.equal(read('github-path'), null);
});

test('fails if mise fails', () => {
  assert.equal(run('', { exit: 3 }).status, 1);
});
