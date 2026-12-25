import assert from 'node:assert/strict';
import test from 'node:test';
import { isConventional } from './title.mjs';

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
  'feat(): empty scope': false,
};

for (const [title, want] of Object.entries(cases)) {
  test(`"${title}" is ${want ? 'accepted' : 'rejected'}`, () => assert.equal(isConventional(title), want));
}
