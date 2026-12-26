import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const file = `zizmor-${{ arm64: 'aarch64', x64: 'x86_64' }[process.arch]}-unknown-linux-gnu.tar.gz`;
const downloads = [
  `gh release download v1.2.3 --pattern ${file} --dir /temp --clobber --repo zizmorcore/zizmor`,
  `gh attestation verify /temp/${file} --source-ref refs/tags/v1.2.3 --repo zizmorcore/zizmor`,
];
const defaultConfig = readFileSync(join(import.meta.dirname, 'zizmor.yaml'), 'utf8');

const run = ({ isPrivate = false, end = 'exit 0', config, verified, env } = {}) =>
  runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    verified,
    env: {
      ZIZMOR_VERSION: '1.2.3',
      PRIVATE: String(isPrivate),
      STRICT_COLLECTION: 'true',
      MIN_SEVERITY: 'high',
      ...env,
    },
    setup: (path) => {
      writeFileSync(path('log'), '');
      if (config) writeFileSync(path(`repo/${config}`), 'own');
      const zizmor = `#!/bin/sh\necho "zizmor $*" >> '${path('log')}'\necho report\n${end}\n`;
      writeFileSync(path('zizmor'), zizmor, { mode: 0o755 });
      execFileSync('tar', ['-czf', path('release'), '-C', path(''), 'zizmor']);
    },
  });

test('writes a report for a public repository', () => {
  const { status, log, read } = run();
  assert.equal(status, 0);
  assert.deepEqual(log, [...downloads, 'zizmor --strict-collection --format=sarif .']);
  assert.equal(read('temp/zizmor.sarif'), 'report\n');
});

test('fails on a finding in a private repository', () => {
  const { status, log, read } = run({ isPrivate: true, end: 'exit 14' });
  assert.equal(status, 1);
  assert.deepEqual(log, [...downloads, 'zizmor --strict-collection --min-severity high .']);
  assert.equal(read('temp/zizmor.sarif'), null);
});

test('uses the settings of the caller', () => {
  const { log } = run({ isPrivate: true, env: { VERSION: '1.0.0', STRICT_COLLECTION: 'false', MIN_SEVERITY: 'low' } });
  assert.match(log[0], /^gh release download v1\.0\.0 /);
  assert.equal(log.at(-1), 'zizmor --min-severity low .');
  assert.equal(run({ env: { STRICT_COLLECTION: '' } }).status, 1);
});

test('fails with the reason if zizmor is killed', () => {
  const { status, stderr } = run({ end: 'kill -9 $$' });
  assert.equal(status, 1);
  assert.match(stderr, /SIGKILL/);
});

test('does not run a file with a bad signature', () => {
  const { status, log } = run({ verified: false });
  assert.equal(status, 1);
  assert.deepEqual(log, downloads);
});

test('adds the default configuration', () => {
  assert.equal(run().read('repo/.github/zizmor.yaml'), defaultConfig);
});

for (const config of ['zizmor.yml', 'zizmor.yaml', '.github/zizmor.yml', '.github/zizmor.yaml']) {
  test(`keeps ${config} of the repository`, () => {
    const { read } = run({ config });
    assert.equal(read(`repo/${config}`), 'own');
    if (config !== '.github/zizmor.yaml') assert.equal(read('repo/.github/zizmor.yaml'), null);
  });
}
