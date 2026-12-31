import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// A fake gh. `pr diff` prints a diff. API posts record their stdin body in
// reviews.json or summary.json inside FAKE_GH_DIR.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
if (args[0] === 'pr') {
  process.stdout.write('diff text\\n');
} else if (args[1].includes('/pulls/')) {
  fs.writeFileSync(path.join(dir, 'reviews.json'), fs.readFileSync(0, 'utf8'));
  process.stdout.write('{}');
} else if (args[1].includes('/issues/')) {
  fs.writeFileSync(path.join(dir, 'summary.json'), fs.readFileSync(0, 'utf8'));
  process.stdout.write('{}');
}
`;

// A fake opencode binary. Prints one text event with fenced JSON, as
// `opencode run --format json` does.
const FAKE_OPENCODE = `#!/usr/bin/env node
const payload = { summary: 'One bug', findings: [{ path: 'src/a.js', line: 7, body: 'Bug' }] };
process.stdout.write(JSON.stringify({ type: 'text', part: { text: '\`\`\`json\\n' + JSON.stringify(payload) + '\\n\`\`\`' } }) + '\\n');
`;

function run(fields = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-opencode-'));
  try {
    mkdirSync(join(dir, 'bin'), { recursive: true });
    const cacheRoot = join(dir, 'cache', 'opencode', '2.7.0');
    mkdirSync(cacheRoot, { recursive: true });
    writeFileSync(join(dir, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(join(cacheRoot, 'opencode'), FAKE_OPENCODE, { mode: 0o755 });
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, 'run-opencode.js')], {
      encoding: 'utf8',
      env: {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        FAKE_GH_DIR: dir,
        RUNNER_TOOL_CACHE: join(dir, 'cache'),
        OPENCODE_API_KEY: 'test-key',
        GITHUB_REPOSITORY: 'me/repo',
        PR_NUMBER: '7',
        HEAD_SHA: 'abc123',
        ...fields,
      },
    });
    const read = (name) => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null);
    return { status, stdout, stderr, reviews: read('reviews.json'), summary: read('summary.json') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('posts inline findings and a summary through gh', () => {
  const got = run();
  assert.equal(got.status, 0);
  assert.match(got.stdout, /OpenCode review finished: 1 valid finding\(s\), 0 invalid finding\(s\)\./);
  assert.deepEqual(got.reviews, {
    commit_id: 'abc123',
    event: 'COMMENT',
    comments: [{ path: 'src/a.js', line: 7, body: '[ai-review-opencode] Bug' }],
  });
  assert.deepEqual(got.summary, { body: '[ai-review-opencode-summary] One bug' });
});

test('fails without an API key', () => {
  const got = run({ OPENCODE_API_KEY: '' });
  assert.equal(got.status, 1);
  assert.match(got.stderr, /::error::OpenCode review failed: OPENCODE_API_KEY is required/);
  assert.equal(got.reviews, null);
});
