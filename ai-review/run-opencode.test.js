import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sha256Hex } from './opencode.js';
import { main } from './run-opencode.js';

// A fake gh. `release download` writes a fake tarball, `pr diff` prints a diff,
// and API posts record their stdin body inside FAKE_GH_DIR.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
if (args[0] === 'release') {
  const outDir = args[args.indexOf('--dir') + 1];
  const asset = args[args.indexOf('--pattern') + 1];
  fs.writeFileSync(path.join(outDir, asset), 'fake-tarball');
} else if (args[0] === 'pr') {
  process.stdout.write('diff text\\n');
} else if (args[1].includes('/pulls/')) {
  fs.writeFileSync(path.join(dir, 'reviews.json'), fs.readFileSync(0, 'utf8'));
  process.stdout.write('{}');
} else if (args[1].includes('/issues/')) {
  fs.writeFileSync(path.join(dir, 'summary.json'), fs.readFileSync(0, 'utf8'));
  process.stdout.write('{}');
}
`;

// A fake tar. Writes the fake opencode binary into the target directory.
const FAKE_TAR = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const outDir = args[args.indexOf('-C') + 1];
const script = [
  '#!/usr/bin/env node',
  "const payload = { summary: 'One bug', findings: [{ path: 'src/a.js', line: 7, body: 'Bug' }] };",
  "process.stdout.write(JSON.stringify({ type: 'text', part: { text: '\`\`\`json\\\\n' + JSON.stringify(payload) + '\\\\n\`\`\`' } }) + '\\\\n');",
].join('\\n') + '\\n';
fs.writeFileSync(path.join(outDir, 'opencode'), script, { mode: 0o755 });
`;

test('posts inline findings and a summary through gh after verifying checksum', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-opencode-'));
  const oldPath = process.env.PATH;
  try {
    mkdirSync(join(dir, 'bin'), { recursive: true });
    mkdirSync(join(dir, 'tmp'), { recursive: true });
    writeFileSync(join(dir, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'tar'), FAKE_TAR, { mode: 0o755 });
    process.env.PATH = `${join(dir, 'bin')}:${oldPath}`;
    process.env.FAKE_GH_DIR = dir;
    main({
      env: {
        PATH: process.env.PATH,
        FAKE_GH_DIR: dir,
        RUNNER_TEMP: join(dir, 'tmp'),
        OPENCODE_API_KEY: 'test-key',
        GITHUB_REPOSITORY: 'me/repo',
        PR_NUMBER: '7',
        HEAD_SHA: 'abc123',
      },
      platform: 'linux',
      arch: 'x64',
      target: { asset: 'opencode-linux-x64.tar.gz', sha256: sha256Hex('fake-tarball') },
      cwd: join(dir, 'tmp'),
    });
    const read = (name) => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null);
    assert.deepEqual(read('reviews.json'), {
      commit_id: 'abc123',
      event: 'COMMENT',
      comments: [{ path: 'src/a.js', line: 7, body: '[ai-review-opencode] Bug' }],
    });
    assert.deepEqual(read('summary.json'), { body: '[ai-review-opencode-summary] One bug' });
  } finally {
    process.env.PATH = oldPath;
    delete process.env.FAKE_GH_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main preserves a structured Muse quota failure in the step output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-muse-quota-'));
  const oldPath = process.env.PATH;
  try {
    mkdirSync(join(dir, 'bin'), { recursive: true });
    mkdirSync(join(dir, 'tmp'), { recursive: true });
    writeFileSync(join(dir, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    const event = JSON.stringify({
      payload_type: 'task.lifecycle.status',
      payload: { event: { details: { facets: [{ error_kind: 'tier_limit' }] } } },
    });
    const binary = '#!/usr/bin/env node\n';
    const curl = `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(process.argv[process.argv.indexOf('--output') + 1], ${JSON.stringify(binary)});\n`;
    const docker = `#!/usr/bin/env node\nif (process.argv[2] === 'run') { console.log(${JSON.stringify(event)}); process.exit(1); }\n`;
    writeFileSync(join(dir, 'bin', 'curl'), curl, { mode: 0o755 });
    writeFileSync(join(dir, 'bin', 'docker'), docker, { mode: 0o755 });
    process.env.PATH = `${join(dir, 'bin')}:${oldPath}`;
    assert.throws(
      () =>
        main({
          env: {
            AI_REVIEW_PROVIDER: 'muse',
            PATH: process.env.PATH,
            RUNNER_TEMP: join(dir, 'tmp'),
            GITHUB_OUTPUT: join(dir, 'output'),
            META_API_KEY: 'dummy',
            GITHUB_REPOSITORY: 'me/repo',
            PR_NUMBER: '7',
            HEAD_SHA: 'abc123',
          },
          platform: 'linux',
          arch: 'x64',
          target: { asset: 'muse-x86-linux', sha256: sha256Hex(binary) },
          cwd: join(dir, 'tmp'),
        }),
      /Command failed/,
    );
    assert.equal(readFileSync(join(dir, 'output'), 'utf8'), 'quota=true\n');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main does not write a quota output for an ordinary provider error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-error-'));
  try {
    assert.throws(
      () => main({ env: { OPENCODE_API_KEY: '', GITHUB_OUTPUT: join(dir, 'output') } }),
      /OPENCODE_API_KEY is required/,
    );
    assert.equal(existsSync(join(dir, 'output')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI entrypoint exits 1 with an error annotation without an API key', () => {
  const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, 'run-opencode.js')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      OPENCODE_API_KEY: '',
      GITHUB_REPOSITORY: 'me/repo',
      PR_NUMBER: '7',
      HEAD_SHA: 'abc123',
    },
  });
  assert.equal(status, 1);
  assert.match(stderr, /::error::OpenCode review failed: OPENCODE_API_KEY is required/);
});
