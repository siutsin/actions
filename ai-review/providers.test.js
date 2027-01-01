import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregate, makeResult, PROVIDERS, parseProviders } from './providers.js';

test('providers default to codex', () => {
  assert.deepEqual(parseProviders(undefined), ['codex']);
  assert.deepEqual(parseProviders(''), ['codex']);
  assert.deepEqual(parseProviders('  '), ['codex']);
});
test('providers parse a set', () => {
  assert.deepEqual(parseProviders('codex'), ['codex']);
  assert.deepEqual(parseProviders('claude'), ['claude']);
  assert.deepEqual(parseProviders('opencode'), ['opencode']);
  assert.deepEqual(parseProviders('muse'), ['muse']);
  assert.deepEqual(parseProviders('codex,muse'), ['codex', 'muse']);
  assert.deepEqual(parseProviders('codex, claude'), ['codex', 'claude']);
  assert.deepEqual(parseProviders('codex,opencode'), ['codex', 'opencode']);
  assert.deepEqual(parseProviders('claude, opencode'), ['claude', 'opencode']);
  assert.deepEqual(parseProviders('claude\ncodex'), ['claude', 'codex']);
  assert.deepEqual(parseProviders('codex,codex'), ['codex']);
});
test('providers none disables all', () => {
  assert.deepEqual(parseProviders('none'), []);
});
test('providers rejects unknown names', () => {
  assert.throws(() => parseProviders('bogus'), /providers must be/);
  assert.throws(() => parseProviders('codex,bogus'), /"bogus"/);
});
test('providers rejects none combined with others', () => {
  assert.throws(() => parseProviders('none,codex'), /cannot combine none/);
  assert.throws(() => parseProviders('none,opencode'), /cannot combine none with codex, claude, opencode or muse/);
});

const r = (state) => makeResult('codex', state);
test('clean and skipped pass', () => {
  assert.equal(aggregate([r('clean'), r('skipped')], true).passed, true);
  assert.equal(aggregate([], true).passed, true);
});
test('findings and errors fail', () => {
  assert.deepEqual(
    aggregate([r('clean'), r('findings')], true).failed.map((x) => x.state),
    ['findings'],
  );
  assert.equal(aggregate([r('error')], false).passed, false);
});
test('a timeout fails only when fail_on_timeout is set', () => {
  assert.equal(aggregate([r('timeout')], true).passed, false);
  assert.equal(aggregate([r('timeout')], false).passed, true);
  assert.equal(aggregate([r('timeout'), r('findings')], false).passed, false);
  const timedOut = makeResult('codex', 'timeout', [{ path: 'a.js', line: 1 }]);
  assert.equal(aggregate([timedOut], false).passed, false);
});

const user = { type: 'User', login: 'me' };
const pr = (fields = {}) => ({
  url: 'u',
  user,
  author_association: 'OWNER',
  draft: false,
  head: { repo: { full_name: 'me/repo' } },
  ...fields,
});
const gateCtx = (fields = {}) => ({
  pr: pr(),
  sender: user,
  repository: 'me/repo',
  workflowPath: '.github/workflows/ai-review.yaml',
  allowedRoles: ['OWNER'],
  allowedBots: [],
  reviewDrafts: false,
  skipIfChanged: [],
  changedFiles: () => ['README.md'],
  ...fields,
});

test('codex skips forks and drafts only', () => {
  assert.equal(PROVIDERS.codex.skipReason(gateCtx()), null);
  assert.match(PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ head: { repo: { full_name: 'me/fork' } } }) })), /fork/);
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ head: { repo: null } }) })), 'the PR comes from a fork');
  assert.match(PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ draft: true }) })), /draft/);
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ draft: true }), reviewDrafts: true })), null);
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ author_association: 'COLLABORATOR' }) })), null);
});

test('codex skips a bot author, whatever the login', () => {
  const botAuthor = (login) => pr({ user: { type: 'Bot', login } });
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: botAuthor('renovate[bot]') })), 'the PR author is a bot');
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: botAuthor('anything') })), 'the PR author is a bot');
  // The bot reason wins over fork and draft.
  const botForkDraft = pr({ user: { type: 'Bot', login: 'x' }, head: { repo: null }, draft: true });
  assert.equal(PROVIDERS.codex.skipReason(gateCtx({ pr: botForkDraft })), 'the PR author is a bot');
  // A human with a bot-like login is still reviewed.
  assert.equal(
    PROVIDERS.codex.skipReason(gateCtx({ pr: pr({ user: { type: 'User', login: 'renovate[bot]' } }) })),
    null,
  );
});

test('claude skips a bot author even when the bot is allowed', () => {
  const botAuthor = pr({ user: { type: 'Bot', login: 'renovate[bot]' } });
  // The sender is human and the bot is in allowed_bots. The author is still skipped.
  assert.equal(
    PROVIDERS.claude.skipReason(gateCtx({ pr: botAuthor, sender: user, allowedBots: ['renovate'] })),
    'the PR author is a bot',
  );
  assert.equal(PROVIDERS.claude.skipReason(gateCtx({ pr: botAuthor })), 'the PR author is a bot');
  // The bot reason wins over fork and draft.
  const botForkDraft = pr({ user: { type: 'Bot', login: 'x' }, head: { repo: null }, draft: true });
  assert.equal(PROVIDERS.claude.skipReason(gateCtx({ pr: botForkDraft, sender: user })), 'the PR author is a bot');
  // A human with a bot-like login is not skipped for the author.
  assert.equal(
    PROVIDERS.claude.skipReason(gateCtx({ pr: pr({ user: { type: 'User', login: 'renovate[bot]' } }) })),
    null,
  );
});

test('claude uses the full gate', () => {
  const bot = { type: 'Bot', login: 'renovate[bot]' };
  assert.equal(PROVIDERS.claude.skipReason(gateCtx()), null);
  assert.match(PROVIDERS.claude.skipReason(gateCtx({ sender: bot })), /the bot renovate\[bot\]/);
  assert.equal(PROVIDERS.claude.skipReason(gateCtx({ sender: bot, allowedBots: ['renovate'] })), null);
  assert.match(PROVIDERS.claude.skipReason(gateCtx({ pr: pr({ draft: true }) })), /draft/);
  assert.match(PROVIDERS.claude.skipReason(gateCtx({ pr: pr({ author_association: 'NONE' }) })), /not allowed/);
});

test('opencode uses the full gate, like claude', () => {
  const bot = { type: 'Bot', login: 'renovate[bot]' };
  const botAuthor = pr({ user: { type: 'Bot', login: 'renovate[bot]' } });
  assert.equal(PROVIDERS.opencode.skipReason(gateCtx()), null);
  assert.equal(PROVIDERS.opencode.skipReason(gateCtx({ pr: botAuthor, sender: user })), 'the PR author is a bot');
  assert.match(PROVIDERS.opencode.skipReason(gateCtx({ sender: bot })), /the bot renovate\[bot\]/);
  assert.equal(PROVIDERS.opencode.skipReason(gateCtx({ sender: bot, allowedBots: ['renovate'] })), null);
  assert.match(PROVIDERS.opencode.skipReason(gateCtx({ pr: pr({ draft: true }) })), /draft/);
  assert.equal(PROVIDERS.opencode.skipReason(gateCtx({ pr: pr({ draft: true }), reviewDrafts: true })), null);
  assert.match(PROVIDERS.opencode.skipReason(gateCtx({ pr: pr({ author_association: 'NONE' }) })), /not allowed/);
  assert.match(PROVIDERS.opencode.skipReason(gateCtx({ pr: pr({ head: { repo: null } }) })), /fork/);
  assert.match(
    PROVIDERS.opencode.skipReason(gateCtx({ changedFiles: () => ['.github/workflows/ai-review.yaml'] })),
    /changes \.github\/workflows\/ai-review\.yaml/,
  );
});

const headSha = 'abc123';
const codexComment = (sha, unresolved) => ({
  user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
  body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: 'completed', has_unresolved_findings: unresolved } })} -->`,
  createdAt: '2026-01-01T00:05:00.000Z',
});
const codexThread = {
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { __typename: 'Bot', login: 'chatgpt-codex-connector' },
        body: 'Bug',
        path: 'src/a.js',
        line: 7,
        createdAt: '2026-01-01T00:05:00.000Z',
        originalCommit: { oid: headSha },
      },
    ],
  },
};

test('codex round reports pending, clean and findings', () => {
  const ctx = { headSha };
  assert.equal(PROVIDERS.codex.round({ comments: [], threads: [] }, ctx).state, 'pending');
  assert.equal(PROVIDERS.codex.round({ comments: [codexComment(headSha, false)], threads: [] }, ctx).state, 'clean');
  const findings = PROVIDERS.codex.round({ comments: [codexComment(headSha, true)], threads: [codexThread] }, ctx);
  assert.equal(findings.state, 'findings');
  assert.deepEqual(findings.findings, [{ path: 'src/a.js', line: 7 }]);
  assert.equal(PROVIDERS.codex.round({ comments: [codexComment(headSha, true)], threads: [] }, ctx).state, 'pending');
  const resolvedThread = structuredClone(codexThread);
  resolvedThread.isResolved = true;
  assert.equal(
    PROVIDERS.codex.round({ comments: [codexComment(headSha, true)], threads: [resolvedThread] }, ctx).state,
    'clean',
  );
  assert.equal(
    PROVIDERS.codex.round({ comments: [codexComment(headSha, false)], threads: [codexThread] }, ctx).state,
    'pending',
  );
  assert.equal(
    PROVIDERS.codex.round({ comments: [codexComment(headSha, false)], threads: [codexThread] }, ctx).detail,
    'open-threads',
  );
  assert.equal(
    PROVIDERS.codex.round({ comments: [codexComment(headSha, true)], threads: [] }, ctx).detail,
    'findings-no-threads',
  );
});

test('codex quota ignores a limit signal while an unresolved head thread exists', () => {
  const ctx = { headSha };
  const failed = {
    user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
    body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: headSha, status: 'failed', has_unresolved_findings: true } })} -->`,
    createdAt: '2026-01-01T00:05:00.000Z',
    updatedAt: '2026-01-01T00:05:02.000Z',
  };
  const limit = {
    user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
    body: 'You have reached your Codex usage limits for code reviews.',
    createdAt: '2026-01-01T00:05:04.000Z',
  };
  const resolvedThread = structuredClone(codexThread);
  resolvedThread.isResolved = true;
  assert.equal(PROVIDERS.codex.quota({ comments: [failed], threads: [] }, ctx), false);
  assert.equal(PROVIDERS.codex.quota({ comments: [failed, limit], threads: [] }, ctx), true);
  assert.equal(PROVIDERS.codex.quota({ comments: [failed, limit], threads: [resolvedThread] }, ctx), true);
  assert.equal(PROVIDERS.codex.quota({ comments: [failed, limit], threads: [codexThread] }, ctx), false);
});

const windowStart = '2026-01-01T00:00:00.000Z';
const claudeThread = {
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { __typename: 'Bot', login: 'claude' },
        body: '[ai-review-claude] Bug',
        path: 'src/b.js',
        line: 2,
        createdAt: '2026-01-01T00:06:00.000Z',
        originalCommit: { oid: headSha },
      },
    ],
  },
};
const claudeSummary = {
  user: { type: 'Bot', login: 'claude[bot]' },
  body: '[ai-review-claude-summary]\nDone',
  createdAt: '2026-01-01T00:07:00.000Z',
};

test('claude round waits for the summary, then reports findings', () => {
  const ctx = { headSha, windowStart };
  assert.equal(PROVIDERS.claude.round({ comments: [], threads: [claudeThread] }, ctx).state, 'pending');
  assert.equal(PROVIDERS.claude.round({ comments: [claudeSummary], threads: [] }, ctx).state, 'clean');
  const findings = PROVIDERS.claude.round({ comments: [claudeSummary], threads: [claudeThread] }, ctx);
  assert.equal(findings.state, 'findings');
  assert.deepEqual(findings.findings, [{ path: 'src/b.js', line: 2 }]);
});

const opencodeThread = {
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { __typename: 'Bot', login: 'github-actions[bot]' },
        body: '[ai-review-opencode] Bug',
        path: 'src/c.js',
        line: 9,
        createdAt: '2026-01-01T00:06:00.000Z',
        originalCommit: { oid: headSha },
      },
    ],
  },
};
const opencodeSummary = {
  user: { type: 'Bot', login: 'github-actions[bot]' },
  body: '[ai-review-opencode-summary]\nDone',
  createdAt: '2026-01-01T00:07:00.000Z',
};

test('opencode round waits for the summary, then reports findings', () => {
  const ctx = { headSha, windowStart };
  assert.equal(PROVIDERS.opencode.round({ comments: [], threads: [opencodeThread] }, ctx).state, 'pending');
  assert.equal(PROVIDERS.opencode.round({ comments: [opencodeSummary], threads: [] }, ctx).state, 'clean');
  const findings = PROVIDERS.opencode.round({ comments: [opencodeSummary], threads: [opencodeThread] }, ctx);
  assert.equal(findings.state, 'findings');
  assert.equal(findings.provider, 'opencode');
  assert.deepEqual(findings.findings, [{ path: 'src/c.js', line: 9 }]);
});
test('muse uses the full gate and marked summaries', () => {
  assert.equal(PROVIDERS.muse.skipReason(gateCtx()), null);
  const summary = {
    user: { type: 'Bot', login: 'github-actions[bot]' },
    body: '[ai-review-muse-summary]\nDone',
    createdAt: '2026-01-01T00:07:00.000Z',
  };
  const thread = structuredClone(opencodeThread);
  thread.comments.nodes[0].body = '[ai-review-muse] Bug';
  const ctx = { headSha, windowStart };
  assert.equal(PROVIDERS.muse.round({ comments: [], threads: [thread] }, ctx).state, 'pending');
  const got = PROVIDERS.muse.round({ comments: [summary], threads: [thread] }, ctx);
  assert.equal(got.provider, 'muse');
  assert.equal(got.state, 'findings');
});

test('codex needs no token; hosted providers do', () => {
  assert.equal(PROVIDERS.claude.requiresToken, true);
  assert.equal(PROVIDERS.opencode.requiresToken, true);
  assert.equal(PROVIDERS.muse.requiresToken, true);
  assert.equal(PROVIDERS.codex.requiresToken, false);
});
