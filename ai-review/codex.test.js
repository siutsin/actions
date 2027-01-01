import assert from 'node:assert/strict';
import test from 'node:test';
import { boundThreads, decide, parseState, quotaFailure, verdictFor } from './codex.js';

const botLogin = 'chatgpt-codex-connector';
const head = 'abc123';
const state = (fields) => `<!-- codex-review-state:v1 ${JSON.stringify(fields)} -->`;
const comment = (body, login = 'chatgpt-codex-connector[bot]') => ({ user: { type: 'Bot', login }, body });

test('parses a nested verdict', () => {
  const body = `Please look. ${state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: true } })}`;
  assert.deepEqual(parseState(body), {
    code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: true },
  });
});
test('no marker means no verdict', () => {
  assert.equal(parseState("Didn't find any major issues"), null);
});
test('broken JSON means no verdict', () => {
  assert.equal(parseState('<!-- codex-review-state:v1 {oops} -->'), null);
});

test('a clean verdict for the head', () => {
  const got = verdictFor(
    [comment(state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: false } }))],
    botLogin,
    head,
  );
  assert.deepEqual(got, { hasUnresolvedFindings: false });
});
test('a findings verdict for the head', () => {
  const got = verdictFor(
    [comment(state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: true } }))],
    botLogin,
    head,
  );
  assert.deepEqual(got, { hasUnresolvedFindings: true });
});
test('the last verdict for the head wins', () => {
  const got = verdictFor(
    [
      comment(state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: false } })),
      comment(state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: true } })),
    ],
    botLogin,
    head,
  );
  assert.deepEqual(got, { hasUnresolvedFindings: true });
});
test('a verdict for the head without the findings flag does not count', () => {
  const got = verdictFor([comment(state({ code_review: { commit_sha: head, status: 'completed' } }))], botLogin, head);
  assert.equal(got, null);
});
test('a failed review for the head does not count', () => {
  const got = verdictFor(
    [comment(state({ code_review: { commit_sha: head, status: 'failed', has_unresolved_findings: false } }))],
    botLogin,
    head,
  );
  assert.equal(got, null);
});
test('verdicts for older commits do not count', () => {
  const got = verdictFor(
    [comment(state({ code_review: { commit_sha: 'old999', status: 'completed', has_unresolved_findings: true } }))],
    botLogin,
    head,
  );
  assert.equal(got, null);
});
test('a human account with the bot name does not count', () => {
  const human = {
    user: { type: 'User', login: 'chatgpt-codex-connector[bot]' },
    body: state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: false } }),
  };
  const noUser = { user: null, body: human.body };
  assert.deepEqual(verdictFor([human, noUser], botLogin, head), null);
});
test('comments of others and text without a verdict do not count', () => {
  const got = verdictFor(
    [comment(state({ code_review: { commit_sha: head } }), 'someone'), comment('hello')],
    botLogin,
    head,
  );
  assert.equal(got, null);
});
test('a verdict without a commit does not count', () => {
  const got = verdictFor([comment(state({ has_unresolved_findings: true }))], botLogin, head);
  assert.equal(got, null);
});
test('the bot login ignores case and the [bot] suffix', () => {
  const got = verdictFor(
    [
      comment(
        state({ code_review: { commit_sha: head, status: 'completed', has_unresolved_findings: false } }),
        'ChatGPT-Codex-Connector[bot]',
      ),
    ],
    botLogin,
    head,
  );
  assert.deepEqual(got, { hasUnresolvedFindings: false });
});

const quotaComment = (body, createdAt, updatedAt) => ({
  ...comment(body),
  createdAt,
  ...(updatedAt ? { updatedAt } : {}),
});
const failedComment = (fields = {}) =>
  quotaComment(state({ code_review: { commit_sha: head, status: 'failed', ...fields } }), '2027-01-01T15:54:26Z');

test('codex quota needs a failed head review and a nearby known limit comment', () => {
  const failed = failedComment();
  for (const text of [
    'You have reached your Codex usage limits for code reviews.',
    'Codex usage limits have been reached for code reviews.',
    'This review could not start because the paying account has exhausted its Codex allowance.',
  ]) {
    const limit = quotaComment(text, '2027-01-01T15:54:28Z');
    assert.equal(quotaFailure([failed, limit], botLogin, head), true);
  }
});

test('codex quota uses the summary update time when the Connector edits an old comment', () => {
  const failed = {
    ...failedComment(),
    createdAt: '2027-01-01T15:50:03Z',
    updatedAt: '2027-01-01T15:54:26Z',
  };
  const limit = quotaComment('Codex usage limits have been reached for code reviews.', '2027-01-01T15:54:28Z');
  assert.equal(quotaFailure([failed, limit], botLogin, head), true);
});

test('codex quota rejects unrelated failures, limits and times', () => {
  const limit = quotaComment('You have reached your Codex usage limits for code reviews.', '2027-01-01T15:54:28Z');
  assert.equal(quotaFailure([failedComment()], botLogin, head), false);
  assert.equal(quotaFailure([limit], botLogin, head), false);
  assert.equal(quotaFailure([failedComment({ commit_sha: 'old' }), limit], botLogin, head), false);
  assert.equal(quotaFailure([failedComment({ status: 'completed' }), limit], botLogin, head), false);
  assert.equal(quotaFailure([failedComment(), { ...limit, body: 'HTTP 429' }], botLogin, head), false);
  assert.equal(quotaFailure([failedComment(), { ...limit, createdAt: '2027-01-01T15:56:00Z' }], botLogin, head), false);
  assert.equal(quotaFailure([failedComment(), { ...limit, createdAt: 'not-a-date' }], botLogin, head), false);
  const human = { ...limit, user: { type: 'User', login: botLogin } };
  assert.equal(quotaFailure([failedComment(), human], botLogin, head), false);
});

const thread = (fields = {}) => ({
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { __typename: 'Bot', login: 'chatgpt-codex-connector' },
        path: 'src/a.js',
        line: 7,
        originalCommit: { oid: head },
      },
    ],
  },
  ...fields,
});

test('keeps a bound thread', () => {
  assert.deepEqual(boundThreads([thread()], botLogin, head), [{ path: 'src/a.js', line: 7, isResolved: false }]);
});
test('keeps a thread whose author has the [bot] suffix', () => {
  const t = thread();
  t.comments.nodes[0].author.login = 'chatgpt-codex-connector[bot]';
  assert.equal(boundThreads([t], botLogin, head).length, 1);
});
test('returns resolved threads with their state', () => {
  assert.deepEqual(boundThreads([thread({ isResolved: true })], botLogin, head), [
    { path: 'src/a.js', line: 7, isResolved: true },
  ]);
});
test('drops threads of other reviews', () => {
  const t = thread();
  t.comments.nodes[0].originalCommit.oid = 'old999';
  assert.deepEqual(boundThreads([t], botLogin, head), []);
});
test('drops threads without a review', () => {
  const t = thread();
  t.comments.nodes[0].originalCommit = null;
  assert.deepEqual(boundThreads([t], botLogin, head), []);
});
test('drops threads by a human account with the bot name', () => {
  const t = thread();
  t.comments.nodes[0].author = { __typename: 'User', login: 'chatgpt-codex-connector' };
  assert.deepEqual(boundThreads([t], botLogin, head), []);
});
test('drops threads of other authors', () => {
  const t = thread();
  t.comments.nodes[0].author.login = 'renovate[bot]';
  assert.deepEqual(boundThreads([t], botLogin, head), []);
});
test('drops threads without an author or a comment', () => {
  const noAuthor = thread();
  noAuthor.comments.nodes[0].author = null;
  const noComment = thread({ comments: { nodes: [] } });
  assert.deepEqual(boundThreads([noAuthor, noComment], botLogin, head), []);
});

test('boundThreads also returns resolved threads', () => {
  const resolved = thread({ isResolved: true });
  assert.deepEqual(boundThreads([thread(), resolved], botLogin, head), [
    { path: 'src/a.js', line: 7, isResolved: false },
    { path: 'src/a.js', line: 7, isResolved: true },
  ]);
});

test('decides pass, fail and wait', () => {
  const one = [{ path: 'a.js', line: 1 }];
  assert.equal(decide(null, []), 'wait');
  assert.equal(decide(null, one), 'wait');
  assert.equal(decide({ hasUnresolvedFindings: true }, one), 'fail');
  assert.equal(decide({ hasUnresolvedFindings: true }, []), 'pass');
  assert.equal(decide({ hasUnresolvedFindings: false }, one), 'wait');
  assert.equal(decide({ hasUnresolvedFindings: false }, []), 'pass');
});
