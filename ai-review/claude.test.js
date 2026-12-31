import assert from 'node:assert/strict';
import test from 'node:test';
import { attributedFindings, summarySeen } from './claude.js';

const head = 'abc123';
const windowStart = '2026-01-01T00:00:00.000Z';
const thread = (fields = {}, first = {}) => ({
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { login: 'github-actions' },
        body: '[ai-review-claude] Bug here',
        path: 'src/a.js',
        line: 7,
        createdAt: '2026-01-01T00:05:00.000Z',
        originalCommit: { oid: head },
        ...first,
      },
    ],
  },
  ...fields,
});

test('keeps a marked finding for the head inside the window', () => {
  assert.deepEqual(attributedFindings([thread()], head, windowStart), [{ path: 'src/a.js', line: 7 }]);
});
test('keeps a finding by claude[bot]', () => {
  assert.equal(attributedFindings([thread({}, { author: { login: 'claude' } })], head, windowStart).length, 1);
});
test('the [bot] suffix and case do not matter', () => {
  assert.equal(
    attributedFindings([thread({}, { author: { login: 'GitHub-Actions[bot]' } })], head, windowStart).length,
    1,
  );
});
test('drops resolved threads', () => {
  assert.deepEqual(attributedFindings([thread({ isResolved: true })], head, windowStart), []);
});
test('drops threads without an author or a comment', () => {
  const noAuthor = thread({}, { author: null });
  const noComment = { isResolved: false, comments: { nodes: [] } };
  assert.deepEqual(attributedFindings([noAuthor, noComment], head, windowStart), []);
});
test('drops threads of other authors', () => {
  assert.deepEqual(attributedFindings([thread({}, { author: { login: 'renovate' } })], head, windowStart), []);
});
test('drops unmarked threads', () => {
  assert.deepEqual(attributedFindings([thread({}, { body: 'Bug here' })], head, windowStart), []);
});
test('the summary marker is not an inline marker', () => {
  const t = thread({}, { body: '[ai-review-claude-summary] Bug here' });
  assert.deepEqual(attributedFindings([t], head, windowStart), []);
});
test('drops threads of other commits and without a commit', () => {
  assert.deepEqual(attributedFindings([thread({}, { originalCommit: { oid: 'old999' } })], head, windowStart), []);
  assert.deepEqual(attributedFindings([thread({}, { originalCommit: null })], head, windowStart), []);
});
test('drops threads from before the run window', () => {
  const t = thread({}, { createdAt: '2025-12-31T23:59:59.000Z' });
  assert.deepEqual(attributedFindings([t], head, windowStart), []);
});
test('keeps a thread exactly at the window start', () => {
  assert.equal(attributedFindings([thread({}, { createdAt: windowStart })], head, windowStart).length, 1);
});

const comment = (fields = {}) => ({
  user: { login: 'github-actions[bot]' },
  body: '[ai-review-claude-summary]\nSummary',
  createdAt: '2026-01-01T00:05:00.000Z',
  ...fields,
});

test('sees a marked summary inside the window', () => {
  assert.equal(summarySeen([comment()], windowStart), true);
});
test('a summary before the window does not count', () => {
  assert.equal(summarySeen([comment({ createdAt: '2025-12-31T23:59:59.000Z' })], windowStart), false);
});
test('an unmarked summary does not count', () => {
  assert.equal(summarySeen([comment({ body: 'Summary' })], windowStart), false);
});
test('a summary by another author does not count', () => {
  assert.equal(summarySeen([comment({ user: { login: 'me' } })], windowStart), false);
  assert.equal(summarySeen([comment({ user: null })], windowStart), false);
});
test('no comments means no summary', () => {
  assert.equal(summarySeen([], windowStart), false);
});
