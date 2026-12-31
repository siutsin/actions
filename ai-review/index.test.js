import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// A fake gh. responses.json holds { files, comments, threads }.
// files is printed for the files endpoint, or fails for "FAIL".
// comments is one entry per poll round: a list of pages, each a list of comments.
// threads is one GraphQL page per call, in call order.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
const res = JSON.parse(fs.readFileSync(path.join(dir, 'responses.json'), 'utf8'));
const bump = (name) => {
  const file = path.join(dir, name);
  const count = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1;
  fs.writeFileSync(file, String(count));
  return count;
};
const joined = args.join(' ');
if (joined.includes('/files')) {
  if (res.files === 'FAIL') process.exit(3);
  process.stdout.write(res.files);
} else if (args[1] === 'graphql') {
  const count = bump('graphql-count');
  const page = res.threads[Math.min(count - 1, res.threads.length - 1)];
  process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: page } } } }));
} else if (joined.includes('/comments')) {
  const page = Number(/[?&]page=(\\d+)/.exec(joined)[1]);
  if (page === 1 && res.failFirstComments && !fs.existsSync(path.join(dir, 'comments-failed'))) {
    fs.writeFileSync(path.join(dir, 'comments-failed'), '1');
    process.stderr.write('boom\\n');
    process.exit(3);
  }
  const round = page === 1 ? bump('comments-round') : Number(fs.readFileSync(path.join(dir, 'comments-round'), 'utf8'));
  const pages = res.comments[Math.min(round - 1, res.comments.length - 1)];
  process.stdout.write(JSON.stringify(pages[page - 1] || []));
}
`;

const user = { type: 'User', login: 'me' };
const prEvent = (fields = {}) => ({
  sender: user,
  pull_request: {
    number: 1,
    url: 'https://api.github.com/repos/me/repo/pulls/1',
    user,
    author_association: 'OWNER',
    draft: false,
    head: { sha: 'abc123', repo: { full_name: 'me/repo' } },
    ...fields,
  },
});
const verdictComment = (sha = 'abc123', unresolved = false, login = 'chatgpt-codex-connector[bot]') => ({
  user: { login },
  body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha }, has_unresolved_findings: unresolved })} -->`,
});
const cleanPage = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
const pageWith = (nodes) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const threadNode = (fields = {}) => ({
  isResolved: false,
  path: 'thread.js',
  line: 3,
  comments: {
    nodes: [
      {
        author: { login: 'chatgpt-codex-connector' },
        path: 'src/a.js',
        line: 7,
        commit: { oid: 'abc123' },
      },
    ],
  },
  ...fields,
});

function run({
  env = {},
  event = prEvent(),
  comments = [[]],
  threads = [cleanPage],
  files = 'README.md\n',
  summary = true,
  failFirstComments = false,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-'));
  try {
    writeFileSync(join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(join(dir, 'responses.json'), JSON.stringify({ files, comments, threads, failFirstComments }));
    writeFileSync(join(dir, 'event.json'), JSON.stringify(event));
    writeFileSync(join(dir, 'output'), '');
    const spawnEnv = {
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_GH_DIR: dir,
      AI_REVIEW_PROVIDER: 'codex',
      ALLOWED_BOTS: '',
      ALLOWED_ROLES: 'OWNER',
      SKIP_IF_CHANGED: '',
      REVIEW_DRAFTS: 'false',
      FAIL_ON_TIMEOUT: 'true',
      WAIT_MINUTES: '0',
      CODEX_BOT_LOGIN: 'chatgpt-codex-connector',
      SUMMARY: 'always',
      INLINE_COMMENTS: 'true',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: join(dir, 'event.json'),
      GITHUB_OUTPUT: join(dir, 'output'),
      GITHUB_REPOSITORY: 'me/repo',
      GITHUB_WORKFLOW_REF: 'me/repo/.github/workflows/ai-review.yaml@refs/pull/1/merge',
    };
    if (summary) spawnEnv.GITHUB_STEP_SUMMARY = join(dir, 'summary');
    for (const [key, value] of Object.entries(env)) {
      if (value === null) delete spawnEnv[key];
      else spawnEnv[key] = value;
    }
    const { status, stdout } = spawnSync(process.execPath, [join(import.meta.dirname, 'index.js')], {
      encoding: 'utf8',
      env: spawnEnv,
    });
    return {
      status,
      stdout,
      output: readFileSync(join(dir, 'output'), 'utf8'),
      summaryText: existsSync(join(dir, 'summary')) ? readFileSync(join(dir, 'summary'), 'utf8') : null,
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('provider none passes with a notice', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: 'none' } });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=none\nshould-run=false\n');
  assert.match(got.stdout, /AI review did not run, because provider is none/);
});

test('an unknown provider fails', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: 'bogus' } });
  assert.equal(got.status, 1);
  assert.equal(got.output, '');
  assert.match(got.stdout, /provider must be codex, claude or none, but it is "bogus"/);
});

test('without a provider it defaults to codex and skips drafts', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: null }, event: prEvent({ draft: true }) });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=codex\nshould-run=false\n');
  assert.match(got.stdout, /because the PR is a draft/);
});

test('other events pass with a notice', () => {
  const got = run({ env: { GITHUB_EVENT_NAME: 'issues' }, event: { sender: user } });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=codex\nshould-run=false\n');
  assert.match(got.stdout, /the event issues is not supported/);
});

test('fork PRs skip', () => {
  const event = prEvent({ head: { sha: 'abc123', repo: { full_name: 'me/fork' } } });
  const got = run({ event });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /because the PR comes from a fork/);
});

test('claude skips a bot that is not allowed', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = run({ env: { AI_REVIEW_PROVIDER: 'claude' }, event });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /because the bot renovate\[bot\] started this run/);
});

test('claude lets an allowed bot push run', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = run({
    env: { AI_REVIEW_PROVIDER: 'claude', ALLOWED_BOTS: 'renovate', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event,
  });
  assert.equal(got.status, 0);
  assert.match(got.output, /should-run=true/);
});

test('codex does not skip a PR by a collaborator', () => {
  const got = run({ event: prEvent({ author_association: 'COLLABORATOR' }), comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('codex does not skip a bot push', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = run({ event, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('codex does not skip for skip_if_changed', () => {
  const got = run({ env: { SKIP_IF_CHANGED: 'README.md' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('claude without a token fails', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: 'claude' } });
  assert.equal(got.status, 1);
  assert.equal(got.output, 'provider=claude\nshould-run=false\n');
  assert.match(got.stdout, /claude_code_oauth_token is required when provider is claude/);
});

test('claude with a token should run', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' } });
  assert.equal(got.status, 0);
  assert.match(got.output, /^provider=claude\nshould-run=true\nallowed-bots=\nreporting=Post /);
});

test('claude skips a draft before the token check', () => {
  const got = run({ env: { AI_REVIEW_PROVIDER: 'claude' }, event: prEvent({ draft: true }) });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=claude\nshould-run=false\n');
});

test('a clean Codex verdict passes', () => {
  const got = run({ comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=codex\nshould-run=false\nresult=passed\n');
  assert.match(got.stdout, /Codex review passed for abc123/);
  assert.match(got.summaryText, /Codex review passed for abc123/);
});

test('the bot login ignores case and the [bot] suffix', () => {
  const got = run({ comments: [[[verdictComment('abc123', false, 'ChatGPT-Codex-Connector[bot]')]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('findings with an unresolved thread fail fast', () => {
  const got = run({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([threadNode()])] });
  assert.equal(got.status, 1);
  assert.equal(got.output, 'provider=codex\nshould-run=false\nresult=failed\n');
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved Codex finding/);
  assert.match(got.stdout, /Codex review found unresolved issues for abc123/);
});

test('a finding without a line fails without a line', () => {
  const node = threadNode({ line: null });
  node.comments.nodes[0].line = null;
  const got = run({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([node])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js::Unresolved Codex finding/);
  assert.doesNotMatch(got.stdout, /line=/);
});

test('findings resolved in the UI pass', () => {
  const got = run({ comments: [[[verdictComment('abc123', true)]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('a clean verdict waits until the threads are resolved', () => {
  const got = run({
    comments: [[[verdictComment()]], [[verdictComment()]]],
    threads: [pageWith([threadNode()]), cleanPage],
    env: { WAIT_MINUTES: '1' },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('no verdict fails at the timeout', () => {
  const got = run({ comments: [[[{ user: { login: 'chatgpt-codex-connector[bot]' }, body: 'working on it' }]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Codex review did not arrive for abc123 within 0 min/);
  assert.doesNotMatch(got.stdout, /older commits/);
});

test('only older verdicts fail at the timeout and say so', () => {
  const got = run({ comments: [[[verdictComment('old999', true)]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Only verdicts for older commits exist\./);
});

test('fail_on_timeout false passes at the timeout with a warning', () => {
  const got = run({ env: { FAIL_ON_TIMEOUT: 'false' }, summary: false });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'provider=codex\nshould-run=false\nresult=passed\n');
  assert.match(got.stdout, /::warning::Codex review did not arrive/);
  assert.equal(got.summaryText, null);
});

test('wait_minutes must be a number', () => {
  const got = run({ env: { WAIT_MINUTES: 'x' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /wait_minutes must be a non-negative number, but it is "x"/);
});

test('the poll interval must not be negative', () => {
  const got = run({ env: { AI_REVIEW_POLL_SECONDS: '-1' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /AI_REVIEW_POLL_SECONDS must be a non-negative number/);
});

test('an empty poll interval uses the default', () => {
  const got = run({ env: { AI_REVIEW_POLL_SECONDS: '' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
});

test('comments are read page by page', () => {
  const many = Array.from({ length: 100 }, () => ({ user: { login: 'someone' }, body: 'x' }));
  const got = run({ comments: [[many, [verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('threads are read page by page', () => {
  const first = { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [threadNode({ isResolved: true })] };
  const got = run({ comments: [[[verdictComment()]]], threads: [first, cleanPage] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /passed/);
});

test('a verdict that arrives in a later round passes', () => {
  const got = run({
    comments: [[[]], [[verdictComment()]]],
    env: { WAIT_MINUTES: '1', AI_REVIEW_POLL_SECONDS: '0.01' },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /has not arrived yet/);
  assert.match(got.stdout, /passed/);
});

test('index fails if the file list fails', () => {
  const got = run({
    env: { AI_REVIEW_PROVIDER: 'claude', SKIP_IF_CHANGED: 'AGENTS.md' },
    files: 'FAIL',
  });
  assert.equal(got.status, 1);
  assert.equal(got.output, '');
});

test('open threads at the deadline fail with annotations', () => {
  const got = run({ comments: [[[verdictComment()]]], threads: [pageWith([threadNode()])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved Codex finding/);
  assert.match(got.stdout, /Codex review found unresolved issues for abc123/);
  assert.doesNotMatch(got.stdout, /did not arrive/);
});

test('open threads at the deadline fail even when fail_on_timeout is false', () => {
  const got = run({
    env: { FAIL_ON_TIMEOUT: 'false' },
    comments: [[[verdictComment()]]],
    threads: [pageWith([threadNode()])],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /found unresolved issues/);
});

test('a failed gh call is retried', () => {
  const got = run({
    failFirstComments: true,
    comments: [[[verdictComment()]]],
    env: { WAIT_MINUTES: '1', AI_REVIEW_POLL_SECONDS: '0' },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /Could not read the Codex review yet/);
  assert.match(got.stdout, /passed/);
});

test('a failed gh call at the deadline fails with the timeout', () => {
  const got = run({ failFirstComments: true, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Could not read the Codex review yet/);
  assert.match(got.stdout, /did not arrive/);
});
