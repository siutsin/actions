import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// A fake gh. responses.json holds { files, comments, threads, failFirstComments }.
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
  if (page === 1 && res.failAllComments) {
    process.stderr.write('boom\\n');
    process.exit(3);
  }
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
const verdictComment = (sha = 'abc123', unresolved = false) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha }, has_unresolved_findings: unresolved })} -->`,
  created_at: '2026-01-01T00:05:00.000Z',
});
const claudeSummary = {
  user: { login: 'github-actions[bot]' },
  body: '[ai-review-claude-summary]\nDone',
  created_at: '2026-01-01T00:07:00.000Z',
};
const cleanPage = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
const pageWith = (nodes) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const codexThread = {
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { login: 'chatgpt-codex-connector' },
        body: 'Bug',
        path: 'src/a.js',
        line: 7,
        createdAt: '2026-01-01T00:05:00.000Z',
        originalCommit: { oid: 'abc123' },
      },
    ],
  },
};
const claudeThread = {
  isResolved: false,
  comments: {
    nodes: [
      {
        author: { login: 'github-actions' },
        body: '[ai-review-claude] Bug',
        path: 'src/b.js',
        line: 2,
        createdAt: '2026-01-01T00:06:00.000Z',
        originalCommit: { oid: 'abc123' },
      },
    ],
  },
};

function run(
  phase,
  {
    env = {},
    event = prEvent(),
    comments = [[]],
    threads = [cleanPage],
    files = 'README.md\n',
    summary = true,
    failFirstComments = false,
    failAllComments = false,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-'));
  try {
    writeFileSync(join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(
      join(dir, 'responses.json'),
      JSON.stringify({ files, comments, threads, failFirstComments, failAllComments }),
    );
    writeFileSync(join(dir, 'event.json'), JSON.stringify(event));
    writeFileSync(join(dir, 'output'), '');
    const spawnEnv = {
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_GH_DIR: dir,
      AI_REVIEW_PROVIDERS: 'codex',
      ALLOWED_BOTS: '',
      ALLOWED_ROLES: 'OWNER',
      REVIEW_DRAFTS: 'false',
      FAIL_ON_TIMEOUT: 'true',
      WAIT_MINUTES: '0',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      WINDOW_START: '2026-01-01T00:00:00.000Z',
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
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'index.js'), ...(phase === 'check' ? ['check'] : [])],
      {
        encoding: 'utf8',
        env: spawnEnv,
      },
    );
    return {
      status,
      stdout,
      stderr,
      output: readFileSync(join(dir, 'output'), 'utf8'),
      summaryText: existsSync(join(dir, 'summary')) ? readFileSync(join(dir, 'summary'), 'utf8') : null,
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const gate = (options) => run('gate', options);
const check = (options) => run('check', options);

test('gate with providers none disables all', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'none' } });
  assert.equal(got.status, 0);
  assert.match(got.output, /^enabled-providers=\nclaude-should-run=false\n/);
  assert.match(got.stdout, /because providers is none/);
});
test('gate rejects an unknown provider', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'bogus' } });
  assert.equal(got.status, 1);
  assert.match(got.stderr, /providers must be/);
});
test('gate defaults to codex and skips drafts', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: null }, event: prEvent({ draft: true }) });
  assert.equal(got.status, 0);
  assert.match(got.output, /enabled-providers=codex\nclaude-should-run=false/);
  assert.match(got.stdout, /codex did not run, because the PR is a draft/);
});
test('gate skips other events', () => {
  const got = gate({ env: { GITHUB_EVENT_NAME: 'issues' }, event: { sender: user } });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /the event issues is not supported/);
  assert.match(got.output, /claude-should-run=false/);
});
test('gate lets claude run with a token', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' } });
  assert.equal(got.status, 0);
  assert.match(got.output, /claude-should-run=true\nwindow-start=\d{4}-\d{2}-\d{2}T.*\nreporting=Post /);
});
test('gate does not fail when the claude token is missing', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'claude' } });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /::error::claude_code_oauth_token is required when provider is claude\./);
  assert.match(got.output, /claude-should-run=false/);
});
test('gate skips claude for a draft', () => {
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event: prEvent({ draft: true }),
  });
  assert.match(got.output, /claude-should-run=false/);
  assert.match(got.stdout, /claude did not run, because the PR is a draft/);
});
test('gate applies the author gate to claude only', () => {
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event: prEvent({ author_association: 'COLLABORATOR' }),
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /claude did not run, because the PR author is not allowed/);
  assert.doesNotMatch(got.stdout, /codex did not run/);
  assert.match(got.output, /claude-should-run=false/);
});
test('gate skips a bot that is not allowed for claude', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, event });
  assert.match(got.stdout, /claude did not run, because the bot renovate\[bot\]/);
});
test('gate lets an allowed bot push run claude', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'claude', ALLOWED_BOTS: 'renovate', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event,
  });
  assert.match(got.output, /claude-should-run=true/);
});

test('check passes a clean codex verdict', () => {
  const got = check({ comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
  assert.equal(got.summaryText, '- codex: clean\n');
});
test('check fails codex findings with annotations', () => {
  const got = check({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([codexThread])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved codex finding/);
  assert.equal(got.summaryText, '- codex: findings (1 unresolved)\n');
});
test('check fails a codex finding without a line', () => {
  const thread = structuredClone(codexThread);
  thread.comments.nodes[0].line = null;
  const got = check({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([thread])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js::Unresolved codex finding/);
});
test('check fails at the codex timeout', () => {
  const got = check({
    comments: [
      [[{ user: { login: 'chatgpt-codex-connector[bot]' }, body: 'working', created_at: '2026-01-01T00:05:00.000Z' }]],
    ],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Codex review did not arrive for abc123 within 0 min/);
  assert.doesNotMatch(got.stdout, /older commits/);
});
test('check says so when only older verdicts exist', () => {
  const got = check({ comments: [[[verdictComment('old999', true)]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Only verdicts for older commits exist\./);
});
test('check passes at the timeout when fail_on_timeout is false', () => {
  const got = check({ env: { FAIL_ON_TIMEOUT: 'false' }, summary: false });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
  assert.match(got.stdout, /::warning::Codex review did not arrive/);
  assert.equal(got.summaryText, null);
});
test('check rejects a non-number wait_minutes', () => {
  const got = check({ env: { WAIT_MINUTES: 'x' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /wait_minutes must be a non-negative number/);
});
test('check rejects a negative poll interval', () => {
  const got = check({ env: { WAIT_MINUTES: '1', AI_REVIEW_POLL_SECONDS: '-1' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /AI_REVIEW_POLL_SECONDS must be a non-negative number/);
});
test('check uses the default poll interval when empty', () => {
  const got = check({ env: { AI_REVIEW_POLL_SECONDS: '' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
});
test('check reads comments page by page', () => {
  const many = Array.from({ length: 100 }, () => ({
    user: { login: 'someone' },
    body: 'x',
    created_at: '2026-01-01T00:05:00.000Z',
  }));
  const got = check({ comments: [[many, [verdictComment()]]] });
  assert.equal(got.status, 0);
});
test('check reads threads page by page', () => {
  const first = { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [structuredClone(codexThread)] };
  first.nodes[0].isResolved = true;
  const got = check({ comments: [[[verdictComment()]]], threads: [first, cleanPage] });
  assert.equal(got.status, 0);
});
test('check waits for a later verdict', () => {
  const got = check({
    comments: [[[]], [[verdictComment()]]],
    env: { WAIT_MINUTES: '1', AI_REVIEW_POLL_SECONDS: '0.01' },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /Waiting for codex/);
});
test('check retries a failed gh call', () => {
  const got = check({
    failFirstComments: true,
    comments: [[[verdictComment()]]],
    env: { WAIT_MINUTES: '1', AI_REVIEW_POLL_SECONDS: '0' },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /Could not read provider results yet/);
});
test('check fails a failed gh call at the deadline', () => {
  const got = check({ failFirstComments: true, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Could not read provider results for abc123 before the deadline/);
  assert.equal(got.summaryText, '- codex: error\n');
});
test('check passes on other events', () => {
  const got = check({ env: { GITHUB_EVENT_NAME: 'push' }, event: { sender: user } });
  assert.equal(got.status, 0);
  assert.equal(got.stdout, '');
});
test('check annotates open threads at the deadline', () => {
  const got = check({ comments: [[[verdictComment()]]], threads: [pageWith([codexThread])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved codex finding/);
  assert.match(
    got.stdout,
    /::error::Codex review for abc123 is clean but its threads are still unresolved after 0 min\./,
  );
  assert.equal(got.summaryText, '- codex: timeout (1 unresolved)\n');
});
test('check passes drafts and forks without polling', () => {
  const draft = check({ event: prEvent({ draft: true }) });
  assert.equal(draft.status, 0);
  assert.equal(draft.summaryText, '- codex: skipped\n');
  const fork = check({ event: prEvent({ head: { sha: 'abc123', repo: { full_name: 'me/fork' } } }) });
  assert.equal(fork.status, 0);
  assert.equal(fork.summaryText, '- codex: skipped\n');
});
test('check passes with no providers', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'none' } });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
});
test('check fails claude without a token', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'claude' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::claude_code_oauth_token is required when provider is claude/);
});
test('check fails if the claude file list fails', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'claude' }, files: 'FAIL' });
  assert.equal(got.status, 1);
  assert.equal(got.output, '');
});
test('check passes a clean claude summary', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    comments: [[[claudeSummary]]],
  });
  assert.equal(got.status, 0);
  assert.equal(got.summaryText, '- claude: clean\n');
});
test('check fails attributed claude findings', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    comments: [[[claudeSummary]]],
    threads: [pageWith([claudeThread])],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/b\.js,line=2::Unresolved claude finding/);
});
test('check ignores unmarked claude threads', () => {
  const thread = structuredClone(claudeThread);
  thread.comments.nodes[0].body = 'Bug';
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    comments: [[[claudeSummary]]],
    threads: [pageWith([thread])],
  });
  assert.equal(got.status, 0);
});
test('check fails when the claude summary never arrives', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Claude review did not finish for abc123 within 0 min/);
});
test('combined providers pass when both are clean', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    comments: [[[verdictComment(), claudeSummary]]],
  });
  assert.equal(got.status, 0);
  assert.equal(got.summaryText, '- codex: clean\n- claude: clean\n');
});
test('combined providers wait for every provider before failing', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok', WAIT_MINUTES: '1' },
    comments: [[[verdictComment('abc123', true)]], [[verdictComment('abc123', true), claudeSummary]]],
    threads: [pageWith([codexThread]), pageWith([codexThread])],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Waiting for claude/);
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved codex finding/);
  assert.equal(got.summaryText, '- codex: findings (1 unresolved)\n- claude: clean\n');
});
test('combined providers fail on a missing claude token but still poll codex', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude' },
    comments: [[[verdictComment()]]],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /claude_code_oauth_token is required/);
  assert.equal(got.summaryText, '- codex: clean\n- claude: error\n');
});
test('combined providers pass when claude is skipped but codex is clean', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event: prEvent({ author_association: 'COLLABORATOR' }),
    comments: [[[verdictComment()]]],
  });
  assert.equal(got.status, 0);
  assert.equal(got.summaryText, '- codex: clean\n- claude: skipped\n');
});

test('check passes findings resolved in the UI', () => {
  const thread = structuredClone(codexThread);
  thread.isResolved = true;
  const got = check({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([thread])] });
  assert.equal(got.status, 0);
  assert.equal(got.summaryText, '- codex: clean\n');
});
test('check fails a permanent read error even when fail_on_timeout is false', () => {
  const got = check({ failAllComments: true, env: { FAIL_ON_TIMEOUT: 'false' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Could not read provider results for abc123 before the deadline/);
  assert.equal(got.summaryText, '- codex: error\n');
});

test('check fails when the claude step failed', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_STEP_OUTCOME: 'failure' },
    comments: [[[claudeSummary]]],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Claude step failed before its marked summary arrived\./);
  assert.equal(got.summaryText, '- claude: error\n');
});

test('check reports findings without threads at the deadline', () => {
  const got = check({ comments: [[[verdictComment('abc123', true)]]] });
  assert.equal(got.status, 1);
  assert.match(
    got.stdout,
    /::error::Codex review reported findings for abc123 but no thread for this head arrived within 0 min\./,
  );
  assert.equal(got.summaryText, '- codex: timeout\n');
});
