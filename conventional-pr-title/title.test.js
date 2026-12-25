import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isConventional } from './title.js';

const cases = {
  'chore: add project baseline': true,
  'chore(deps): update module golang.org/x/text to v0.46.0': true,
  'feat!: drop old input': true,
  'fix(api/v1)!: rename field': true,
  '': false,
  'Configure Renovate': false,
  'Feat: wrong case': false,
  'feature: unknown type': false,
  'feat:no space': false,
  'feat: ': false,
  'feat:  two spaces': false,
  'WIP feat: text before the type': false,
  'feat(): empty scope': false,
};

for (const [title, want] of Object.entries(cases)) {
  test(`"${title}" is ${want ? 'accepted' : 'rejected'}`, () => assert.equal(isConventional(title), want));
}

const events = [
  ['a good title', { pull_request: { title: 'feat: add x' } }, 0],
  ['a bad title', { pull_request: { title: 'Add x' } }, 1],
  ['an event without a PR', {}, 1],
];
for (const [name, event, status] of events) {
  test(`index exits with ${status} for ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-title-'));
    try {
      const file = join(dir, 'event.json');
      writeFileSync(file, JSON.stringify(event));
      const run = spawnSync(process.execPath, [join(import.meta.dirname, 'index.js')], {
        env: { GITHUB_EVENT_PATH: file },
      });
      assert.equal(run.status, status);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
}
