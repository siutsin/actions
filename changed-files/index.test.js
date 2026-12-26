import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const pr = { pull_request: { number: 7 } };
const push = { before: 'a1', after: 'b2' };

function run({ files = '**/*.go', changed = [], event = pr }) {
  const env = { INPUT_FILES: files, INPUT_GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'me/repo' };
  return runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    env,
    setup(path) {
      env.GITHUB_EVENT_PATH = path('event');
      env.GITHUB_OUTPUT = path('output');
      writeFileSync(path('log'), '');
      writeFileSync(path('event'), JSON.stringify(event));
      writeFileSync(path('files'), changed.map((file) => `${JSON.stringify([file].flat())}\n`).join(''));
      writeFileSync(
        path('bin/gh'),
        `#!/bin/sh\n[ "$GH_TOKEN" = token ] || exit 1\necho "$2" >> '${path('log')}'\ncat '${path('files')}'\n`,
        { mode: 0o755 },
      );
    },
  });
}

for (const [files, file, want] of [
  ['**/*.go', 'main.go', true],
  ['**/*.go', 'a/.b/main.go', true],
  ['**/*.go', 'main.gox', false],
  ['**/*.go', 'main_go', false],
  ['*.go', 'a/main.go', false],
  ['vendor/**', 'vendor/a/b', true],
  ['vendor/**', 'my/vendor/a', false],
  ['BUCK\n\n  **/BUCK\n', 'a/BUCK', true],
  ['go.mod', 'go.mod', true],
  ['go.mod', 'a/go.mod', false],
  ['c++/*', 'c++/a', true],
  ['old/*', ['new/a', 'old/a'], true],
]) {
  test(`${JSON.stringify(files)} ${want ? 'matches' : 'does not match'} ${file}`, () => {
    const { status, read, log } = run({ files, changed: ['README.md', file] });
    assert.equal(status, 0);
    assert.equal(read('output'), `matched=${want}\n`);
    assert.deepEqual(log, ['repos/me/repo/pulls/7/files?per_page=100']);
  });
}

test('compares the commits of a push', () => {
  const { read, log } = run({ event: push, changed: ['README.md'] });
  assert.equal(read('output'), 'matched=false\n');
  assert.deepEqual(log, ['repos/me/repo/compare/a1...b2']);
});

for (const [name, options] of Object.entries({
  'a new branch': { event: { before: '0'.repeat(40), after: 'b2' } },
  'a force push': { event: { ...push, forced: true } },
  'another event': { event: {} },
  'a push with too many files': { event: push, changed: Array(300).fill('README.md') },
  'a PR with too many files': { changed: Array(3000).fill('README.md') },
})) {
  test(`counts ${name} as a match`, () => assert.equal(run(options).read('output'), 'matched=true\n'));
}

for (const files of ['', ' \n', 'a[b]', '!a', '{a,b}']) {
  test(`rejects the patterns ${JSON.stringify(files)}`, () => {
    const { status, stderr } = run({ files });
    assert.equal(status, 1);
    assert.match(stderr, /files must list/);
  });
}
