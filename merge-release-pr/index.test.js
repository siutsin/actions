import assert from 'node:assert/strict';
import child from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const sha = 'a'.repeat(40);
const pr = {
  number: 1,
  state: 'open',
  head: { sha },
  labels: [{ name: 'autorelease: pending' }],
  user: { login: 'owner' },
  changed_files: 1,
};
const file = { filename: 'CHANGELOG.md', status: 'modified' };
const manifest = { filename: '.release-please-manifest.json', status: 'added' };
const path = 'repos/owner/repo/pulls/1';
process.env.GITHUB_REPOSITORY = 'owner/repo';
process.env.INPUT_GITHUB_TOKEN = 'fake';
const require = createRequire(import.meta.url);
function invoke(t, { initial = pr, list = [{ number: 1 }], files = [file], current = {}, merged = true } = {}) {
  const replies = [list, initial, files, { ...pr, ...current }, { merged }];
  const calls = [];
  t.mock.method(child, 'execFileSync', (cmd, args, { env }) => {
    assert.equal(env.GH_TOKEN, 'fake');
    assert.equal(cmd, 'gh');
    calls.push(args);
    return JSON.stringify(replies.shift());
  });
  delete require.cache[require.resolve('./index.js')];
  require('./index.js');
  return calls;
}
test('no pending PR', (t) => {
  assert.deepEqual(invoke(t, { list: [] }), [
    [
      'pr',
      'list',
      '--repo',
      'owner/repo',
      '--state',
      'open',
      '--label',
      'autorelease: pending',
      '--limit',
      '1',
      '--json',
      'number',
    ],
  ]);
});
for (const [name, options] of Object.entries({
  owner: {},
  bot: { files: [file, manifest], current: { changed_files: 2, user: { login: 'github-actions[bot]' } } },
}))
  test(name, (t) => {
    assert.deepEqual(invoke(t, options).slice(1), [
      ['api', path],
      ['api', `${path}/files`],
      ['api', path],
      ['api', '--method', 'PUT', `${path}/merge`, '-f', 'merge_method=squash', '-f', `sha=${sha}`],
    ]);
  });
for (const [name, options] of Object.entries({
  list: { list: {} },
  number: { list: [{ number: 0 }] },
  invalid: { list: [{}] },
  closed: { current: { state: 'closed' } },
  wrong: { current: { number: 2 } },
  moved: { current: { head: { sha: 'b'.repeat(40) } } },
  label: { current: { labels: [] } },
  author: { current: { user: { login: 'other' } } },
  missing: { files: [manifest] },
  extra: { files: [{ ...file, filename: 'bad' }, file], current: { changed_files: 2 } },
  duplicate: { files: [file, file], current: { changed_files: 2 } },
  truncated: { current: { changed_files: 2 } },
  rename: { files: [{ ...file, status: 'renamed' }] },
  previous: { files: [{ ...file, previous_filename: 'secret' }] },
  rejected: { merged: false },
  badSha: { initial: { head: { sha: 'short' } } },
  arraySha: { initial: { head: { sha: [sha] } } },
}))
  test(`reject ${name}`, (t) => {
    assert.throws(() => invoke(t, options), /Invalid|Unexpected|failed|did not merge/);
  });
