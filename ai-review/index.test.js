import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  if (res.failThreads) {
    process.stderr.write('boom\\n');
    process.exit(3);
  }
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
  user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
  body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: 'completed', has_unresolved_findings: unresolved } })} -->`,
  created_at: '2026-01-01T00:05:00.000Z',
});
const claudeSummary = {
  user: { type: 'Bot', login: 'claude[bot]' },
  body: '[ai-review-claude-summary]\nDone',
  created_at: '2026-01-01T00:07:00.000Z',
};
const opencodeSummary = {
  user: { type: 'Bot', login: 'github-actions[bot]' },
  body: '[ai-review-opencode-summary]\nDone',
  created_at: '2026-01-01T00:07:00.000Z',
};
const museSummary = {
  user: { type: 'Bot', login: 'github-actions[bot]' },
  body: '[ai-review-muse-summary]\nDone',
  created_at: '2026-01-01T00:07:00.000Z',
};
const codexQuotaComments = () => [
  {
    user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
    body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: 'abc123', status: 'failed', has_unresolved_findings: true } })} -->`,
    created_at: '2026-01-01T00:05:00.000Z',
    updated_at: '2026-01-01T00:05:02.000Z',
  },
  {
    user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
    body: 'You have reached your Codex usage limits for code reviews.',
    created_at: '2026-01-01T00:05:04.000Z',
  },
];
const resultSlot = (provider, state) => ({ provider, state, findings: [], detail: `${provider} ${state}` });
const primaryResults = (...slots) => JSON.stringify(slots.map(([provider, state]) => resultSlot(provider, state)));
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
        originalCommit: { oid: 'abc123' },
      },
    ],
  },
};
const cleanPage = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
const pageWith = (nodes) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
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
        author: { __typename: 'Bot', login: 'claude' },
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
    failFirstComments = false,
    failAllComments = false,
    failThreads = false,
    execution = {},
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-review-'));
  try {
    writeFileSync(join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
    writeFileSync(
      join(dir, 'responses.json'),
      JSON.stringify({ files, comments, threads, failFirstComments, failAllComments, failThreads }),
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
      FALLBACK_PROVIDER: '',
      META_API_KEY: '',
      OPENCODE_API_KEY: '',
      OPENCODE_STEP_OUTCOME: '',
      WINDOW_START: '2026-01-01T00:00:00.000Z',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: join(dir, 'event.json'),
      GITHUB_OUTPUT: join(dir, 'output'),
      GITHUB_REPOSITORY: 'me/repo',
      GITHUB_WORKFLOW_REF: 'me/repo/.github/workflows/ai-review.yaml@refs/pull/1/merge',
    };
    for (const [key, value] of Object.entries(env)) {
      if (value === null) delete spawnEnv[key];
      else spawnEnv[key] = value;
    }
    for (const [key, value] of Object.entries(execution)) {
      spawnEnv[key] = join(dir, `${key}.json`);
      writeFileSync(spawnEnv[key], value);
    }
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'index.js'), ...(['check', 'wait'].includes(phase) ? [phase] : [])],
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
    };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const gate = (options) => run('gate', options);
const wait = (options) => run('wait', options);
const check = (options) => run('check', options);

test('gate with providers none disables all', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'none' } });
  assert.equal(got.status, 0);
  assert.match(got.output, /^claude-should-run=false\n/);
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
  assert.match(got.output, /^claude-should-run=false/);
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
  assert.match(
    got.output,
    /claude-should-run=true\nopencode-should-run=false\nwindow-start=\d{4}-\d{2}-\d{2}T.*\nreporting=Post /,
  );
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
const botPrEvent = () => prEvent({ user: { type: 'Bot', login: 'renovate[bot]' } });
test('gate skips a bot-authored PR for every provider', () => {
  // The sender is human (the prEvent default) and the bot is in allowed_bots.
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok', ALLOWED_BOTS: 'renovate' },
    event: botPrEvent(),
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /codex did not run, because the PR author is a bot\./);
  assert.match(got.stdout, /claude did not run, because the PR author is a bot\./);
  assert.match(got.output, /claude-should-run=false/);
});
test('gate does not skip a human with a bot-like login', () => {
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event: prEvent({ user: { type: 'User', login: 'renovate[bot]' } }),
  });
  assert.doesNotMatch(got.stdout, /PR author is a bot/);
  assert.match(got.output, /claude-should-run=true/);
});
test('gate lets an allowed bot push run claude', () => {
  const event = { ...prEvent(), sender: { type: 'Bot', login: 'renovate[bot]' } };
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'claude', ALLOWED_BOTS: 'renovate', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event,
  });
  assert.match(got.output, /claude-should-run=true/);
});
test('gate lets opencode run with a key', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok' } });
  assert.equal(got.status, 0);
  assert.match(got.output, /claude-should-run=false\nopencode-should-run=true\n/);
});
test('gate does not fail when the opencode key is missing', () => {
  const got = gate({ env: { AI_REVIEW_PROVIDERS: 'opencode' } });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /::error::opencode_api_key is required when provider is opencode\./);
  assert.match(got.output, /opencode-should-run=false/);
});
test('gate skips opencode for a draft', () => {
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok' },
    event: prEvent({ draft: true }),
  });
  assert.match(got.output, /opencode-should-run=false/);
  assert.match(got.stdout, /opencode did not run, because the PR is a draft/);
});
test('gate applies the author gate to opencode only', () => {
  const got = gate({
    env: { AI_REVIEW_PROVIDERS: 'codex,opencode', OPENCODE_API_KEY: 'tok' },
    event: prEvent({ author_association: 'COLLABORATOR' }),
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /opencode did not run, because the PR author is not allowed/);
  assert.doesNotMatch(got.stdout, /codex did not run/);
  assert.match(got.output, /opencode-should-run=false/);
});

test('check passes a clean codex verdict', () => {
  const got = check({ comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
});
test('check fails codex findings with annotations', () => {
  const got = check({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([codexThread])] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/a\.js,line=7::Unresolved codex finding/);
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
      [
        [
          {
            user: { type: 'Bot', login: 'chatgpt-codex-connector[bot]' },
            body: 'working',
            created_at: '2026-01-01T00:05:00.000Z',
          },
        ],
      ],
    ],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Codex review did not arrive for abc123 within 0 min/);
});
test('check passes at the timeout when fail_on_timeout is false', () => {
  const got = check({ env: { FAIL_ON_TIMEOUT: 'false' } });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
  assert.match(got.stdout, /::warning::Codex review did not arrive/);
});
test('check rejects a non-number wait_minutes', () => {
  const got = check({ env: { WAIT_MINUTES: 'x' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /wait_minutes must be a non-negative number/);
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
test('check fails a failed gh call at the deadline', () => {
  const got = check({ failFirstComments: true, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Could not read provider results for abc123 before the deadline/);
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
});
test('check passes drafts and forks without polling', () => {
  const draft = check({ event: prEvent({ draft: true }) });
  assert.equal(draft.status, 0);
  assert.match(draft.stdout, /AI review passed/);
  const fork = check({ event: prEvent({ head: { sha: 'abc123', repo: { full_name: 'me/fork' } } }) });
  assert.equal(fork.status, 0);
  assert.match(fork.stdout, /AI review passed/);
});
test('check passes bot-authored PRs without polling', () => {
  // The fake gh returns no verdict. Any poll would end in a timeout failure,
  // so a pass proves that no provider polled for a verdict.
  for (const providers of ['codex', 'claude', 'opencode', 'codex,claude']) {
    const got = check({
      env: {
        AI_REVIEW_PROVIDERS: providers,
        CLAUDE_CODE_OAUTH_TOKEN: 'tok',
        OPENCODE_API_KEY: 'tok',
        ALLOWED_BOTS: 'renovate',
      },
      event: botPrEvent(),
    });
    assert.equal(got.status, 0, providers);
    assert.match(got.stdout, /AI review passed/);
    assert.doesNotMatch(got.stdout, /Waiting for/);
  }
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
});
test('combined providers fail on a missing claude token but still poll codex', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude' },
    comments: [[[verdictComment()]]],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /claude_code_oauth_token is required/);
});
test('combined providers pass when claude is skipped but codex is clean', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    event: prEvent({ author_association: 'COLLABORATOR' }),
    comments: [[[verdictComment()]]],
  });
  assert.equal(got.status, 0);
});

test('check passes findings resolved in the UI', () => {
  const thread = structuredClone(codexThread);
  thread.isResolved = true;
  const got = check({ comments: [[[verdictComment('abc123', true)]]], threads: [pageWith([thread])] });
  assert.equal(got.status, 0);
});
test('check fails a permanent read error even when fail_on_timeout is false', () => {
  const got = check({ failAllComments: true, env: { FAIL_ON_TIMEOUT: 'false' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Could not read provider results for abc123 before the deadline/);
});

test('check fails when the claude step failed', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'claude', CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_STEP_OUTCOME: 'failure' },
    comments: [[[claudeSummary]]],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::Claude step failed before its marked summary arrived\./);
});

test('check reports findings without threads at the deadline', () => {
  const got = check({ comments: [[[verdictComment('abc123', true)]]] });
  assert.equal(got.status, 1);
  assert.match(
    got.stdout,
    /::error::Codex review reported findings for abc123 but no thread for this head arrived within 0 min\./,
  );
});
test('check uses the default wait when wait_minutes is empty', () => {
  const got = check({ env: { WAIT_MINUTES: '' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
});
test('check uses the default wait when wait_minutes is unset', () => {
  const got = check({ env: { WAIT_MINUTES: null }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 0);
});
test('check rejects a negative wait_minutes', () => {
  const got = check({ env: { WAIT_MINUTES: '-1' }, comments: [[[verdictComment()]]] });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /wait_minutes must be a non-negative number/);
});
test('check fails opencode without a key', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'opencode' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::opencode_api_key is required when provider is opencode/);
});
test('check passes a clean opencode summary', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(got.status, 0);
});
test('check fails attributed opencode findings', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[opencodeSummary]]],
    threads: [pageWith([opencodeThread])],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error file=src\/c\.js,line=9::Unresolved opencode finding/);
});
test('check fails when the opencode summary never arrives', () => {
  const got = check({ env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok' } });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /::error::OpenCode review did not finish for abc123 within 0 min/);
});
test('check fails when the opencode step failed', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'opencode', OPENCODE_API_KEY: 'tok', OPENCODE_STEP_OUTCOME: 'failure' },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(got.status, 1);
  assert.match(
    got.stdout,
    /::error::OpenCode step failed\. See its log and, if posted, the summary comment on the PR\./,
  );
});
test('combined codex and opencode pass when both are clean', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[verdictComment(), opencodeSummary]]],
  });
  assert.equal(got.status, 0);
});

test('gate supports muse and validates fallback_provider', () => {
  const muse = gate({ env: { AI_REVIEW_PROVIDERS: 'muse', META_API_KEY: 'tok' } });
  assert.equal(muse.status, 0);
  assert.match(muse.output, /muse-should-run=true/);
  assert.match(muse.output, /checkout-should-run=true/);
  const missing = gate({ env: { AI_REVIEW_PROVIDERS: 'muse' } });
  assert.match(missing.stdout, /meta_api_key is required/);
  assert.match(missing.output, /muse-should-run=false/);
  const fallback = gate({ env: { FALLBACK_PROVIDER: 'muse', META_API_KEY: 'tok' } });
  assert.match(fallback.output, /fallback-provider=muse/);
  assert.match(fallback.output, /checkout-should-run=true/);
  const codex = gate({ env: { FALLBACK_PROVIDER: 'codex' } });
  assert.match(codex.output, /checkout-should-run=false/);
  const invalid = gate({ env: { FALLBACK_PROVIDER: 'codex,claude' } });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /fallback_provider must be one of/);
});

test('wait emits primary results and enables a backup only after quota', () => {
  const quota = wait({
    env: { FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[codexQuotaComments()]],
  });
  assert.equal(quota.status, 0);
  assert.match(quota.output, /primary-results=.*"state":"quota"/);
  assert.match(quota.output, /opencode-fallback-should-run=true/);
  const quotaWithThread = wait({
    env: { FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok', WAIT_MINUTES: '0' },
    comments: [[codexQuotaComments()]],
    threads: [pageWith([codexThread])],
  });
  assert.equal(quotaWithThread.status, 0);
  assert.match(quotaWithThread.output, /primary-results=.*"state":"timeout"/);
  assert.doesNotMatch(quotaWithThread.output, /"state":"quota"/);
  assert.doesNotMatch(quotaWithThread.output, /fallback-should-run/);
  const clean = wait({
    env: { FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[verdictComment()]]],
  });
  assert.match(clean.output, /primary-results=.*"state":"clean"/);
  assert.doesNotMatch(clean.output, /fallback-should-run=true/);
  const reused = wait({
    env: { AI_REVIEW_PROVIDERS: 'codex,opencode', FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[...codexQuotaComments(), opencodeSummary]]],
  });
  assert.doesNotMatch(reused.output, /fallback-should-run/);
  const off = wait({ comments: [[[verdictComment()]]] });
  assert.match(off.output, /primary-results=.*"state":"clean"/);
  const codex = wait({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      FALLBACK_PROVIDER: 'codex',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
    },
  });
  assert.match(codex.output, /codex-fallback-should-run=false/);
});

test('wait does not run a skipped or keyless backup', () => {
  const skipped = wait({
    env: { FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    event: prEvent({ author_association: 'COLLABORATOR' }),
    comments: [[codexQuotaComments()]],
  });
  assert.match(skipped.output, /opencode-fallback-should-run=false/);
  const keyless = wait({ env: { FALLBACK_PROVIDER: 'muse' }, comments: [[codexQuotaComments()]] });
  assert.match(keyless.output, /muse-fallback-should-run=false/);
  const otherEvent = wait({ env: { GITHUB_EVENT_NAME: 'push' }, event: { sender: user } });
  assert.equal(otherEvent.status, 0);
  assert.equal(otherEvent.output, '');
});

test('a clean new backup replaces a codex quota result', () => {
  const got = check({
    env: {
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
    },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /AI review passed/);
});

test('a backup with findings keeps its verdict', () => {
  const got = check({
    env: {
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
    },
    comments: [[[opencodeSummary]]],
    threads: [pageWith([opencodeThread])],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /Unresolved opencode finding/);
});

test('a backup already in providers is reused without another run', () => {
  const got = check({
    env: { AI_REVIEW_PROVIDERS: 'codex,opencode', FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[...codexQuotaComments(), opencodeSummary]]],
  });
  assert.equal(got.status, 0);
});

test('a reused backup that also exhausted quota fails both slots closed', () => {
  const got = check({
    env: {
      AI_REVIEW_PROVIDERS: 'codex,opencode',
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
    },
    comments: [[codexQuotaComments()]],
  });
  assert.equal(got.status, 1);
  assert.match(got.stdout, /codex quota exhausted; fallback opencode also exhausted its quota/);
});

test('a skipped or keyless backup fails closed and names both providers', () => {
  const skipped = check({
    env: {
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
    },
    event: prEvent({ author_association: 'COLLABORATOR' }),
  });
  assert.equal(skipped.status, 1);
  assert.match(skipped.stdout, /codex.*opencode.*skipped/);
  const keyless = check({
    env: { FALLBACK_PROVIDER: 'muse', PRIMARY_RESULTS: primaryResults(['codex', 'quota']) },
  });
  assert.equal(keyless.status, 1);
  assert.match(keyless.stdout, /codex.*muse.*meta_api_key/);
});

test('a backup quota failure or ordinary error never starts another fallback', () => {
  for (const quota of ['true', '']) {
    const got = check({
      env: {
        FALLBACK_PROVIDER: 'opencode',
        OPENCODE_API_KEY: 'tok',
        OPENCODE_FALLBACK_STEP_OUTCOME: 'failure',
        OPENCODE_FALLBACK_QUOTA: quota,
        PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
      },
    });
    assert.equal(got.status, 1);
    assert.match(got.stdout, /codex quota exhausted; fallback opencode/);
  }
});

test('a backup timeout follows fail_on_timeout and names both providers', () => {
  const got = check({
    env: {
      FAIL_ON_TIMEOUT: 'false',
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
    },
  });
  assert.equal(got.status, 0);
  assert.match(got.stdout, /::warning::codex quota exhausted; fallback opencode: OpenCode review did not finish/);
});

test('a backup that did not run is an error even when timeouts pass', () => {
  // Outcome skipped or empty means the backup step never ran, for example
  // because the wait step failed. It must not become a passing timeout.
  const cases = [
    ['opencode', { OPENCODE_API_KEY: 'tok', OPENCODE_FALLBACK_STEP_OUTCOME: 'skipped' }],
    ['opencode', { OPENCODE_API_KEY: 'tok', OPENCODE_FALLBACK_STEP_OUTCOME: '' }],
    ['muse', { META_API_KEY: 'tok', MUSE_FALLBACK_STEP_OUTCOME: 'skipped' }],
    ['claude', { CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_FALLBACK_STEP_OUTCOME: 'skipped' }],
  ];
  for (const [provider, fields] of cases) {
    const got = check({
      env: {
        FAIL_ON_TIMEOUT: 'false',
        FALLBACK_PROVIDER: provider,
        PRIMARY_RESULTS: primaryResults(['codex', 'quota']),
        ...fields,
      },
    });
    assert.equal(got.status, 1, provider);
    assert.match(
      got.stdout,
      new RegExp(`codex quota exhausted; fallback ${provider} failed: ${provider} fallback did not run`),
    );
    assert.doesNotMatch(got.stdout, /::warning::/);
  }
});

test('ordinary errors, findings and timeouts never fall back', () => {
  const failure = check({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      FALLBACK_PROVIDER: 'muse',
      META_API_KEY: 'tok',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
    },
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stdout, /OpenCode step failed/);
  const findings = check({
    env: { FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
    comments: [[[verdictComment('abc123', true), opencodeSummary]]],
    threads: [pageWith([codexThread])],
  });
  assert.equal(findings.status, 1);
  assert.match(findings.stdout, /Unresolved codex finding/);
  const timeout = check({
    env: { FAIL_ON_TIMEOUT: 'false', FALLBACK_PROVIDER: 'opencode', OPENCODE_API_KEY: 'tok' },
  });
  assert.equal(timeout.status, 0);
  assert.match(timeout.stdout, /Codex review did not arrive/);
});

test('claude quota requires a failed step and a readable rejected event', () => {
  const execution = JSON.stringify([{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }]);
  const got = check({
    env: {
      AI_REVIEW_PROVIDERS: 'claude',
      CLAUDE_CODE_OAUTH_TOKEN: 'tok',
      CLAUDE_STEP_OUTCOME: 'failure',
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
    },
    execution: { CLAUDE_EXECUTION_FILE: execution },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(got.status, 0);
  for (const path of [null, '/does/not/exist']) {
    const failed = check({
      env: {
        AI_REVIEW_PROVIDERS: 'claude',
        CLAUDE_CODE_OAUTH_TOKEN: 'tok',
        CLAUDE_EXECUTION_FILE: path,
        CLAUDE_STEP_OUTCOME: 'failure',
        FALLBACK_PROVIDER: 'opencode',
        OPENCODE_API_KEY: 'tok',
      },
    });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /Claude step failed before its marked summary arrived/);
  }
});

test('opencode and muse quota signals can use a clean backup', () => {
  const opencode = check({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      FALLBACK_PROVIDER: 'muse',
      META_API_KEY: 'tok',
      MUSE_FALLBACK_STEP_OUTCOME: 'success',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
    },
    comments: [[[museSummary]]],
  });
  assert.equal(opencode.status, 0);
  const muse = check({
    env: {
      AI_REVIEW_PROVIDERS: 'muse',
      FALLBACK_PROVIDER: 'opencode',
      META_API_KEY: 'tok',
      MUSE_STEP_OUTCOME: 'failure',
      MUSE_QUOTA: 'true',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
    },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(muse.status, 0);
  const failure = check({
    env: {
      AI_REVIEW_PROVIDERS: 'muse',
      FALLBACK_PROVIDER: 'opencode',
      META_API_KEY: 'tok',
      MUSE_STEP_OUTCOME: 'failure',
      OPENCODE_API_KEY: 'tok',
    },
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stdout, /Muse step failed/);
});

test('codex can be a clean or quota-failed backup', () => {
  const clean = check({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      FALLBACK_PROVIDER: 'codex',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
    },
    comments: [[[verdictComment()]]],
  });
  assert.equal(clean.status, 0);
  const quota = check({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      FALLBACK_PROVIDER: 'codex',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
    },
    comments: [[codexQuotaComments()]],
  });
  assert.equal(quota.status, 1);
  assert.match(quota.stdout, /opencode quota exhausted; fallback codex also exhausted its quota/);
});

test('multiple quota primaries share one backup result', () => {
  const got = check({
    env: {
      FALLBACK_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      PRIMARY_RESULTS: primaryResults(['codex', 'quota'], ['claude', 'quota']),
    },
    comments: [[[opencodeSummary]]],
  });
  assert.equal(got.status, 0);
});

test('muse participates in the normal clean, missing-key and timeout results', () => {
  const clean = check({
    env: { AI_REVIEW_PROVIDERS: 'muse', META_API_KEY: 'tok' },
    comments: [[[museSummary]]],
  });
  assert.equal(clean.status, 0);
  const missing = check({ env: { AI_REVIEW_PROVIDERS: 'muse' } });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /meta_api_key is required/);
  const timeout = check({ env: { AI_REVIEW_PROVIDERS: 'muse', META_API_KEY: 'tok' } });
  assert.equal(timeout.status, 1);
  assert.match(timeout.stdout, /Muse review did not finish/);
});

test('hosted quota keeps unresolved head findings instead of falling back', () => {
  const museThread = structuredClone(opencodeThread);
  museThread.comments.nodes[0].body = '[ai-review-muse] Bug';
  const claudeExecution = JSON.stringify([{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }]);
  const cases = [
    [
      'claude',
      {
        AI_REVIEW_PROVIDERS: 'claude',
        CLAUDE_CODE_OAUTH_TOKEN: 'tok',
        CLAUDE_STEP_OUTCOME: 'failure',
        FALLBACK_PROVIDER: 'opencode',
        OPENCODE_API_KEY: 'tok',
        OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      },
      { CLAUDE_EXECUTION_FILE: claudeExecution },
      claudeThread,
      opencodeSummary,
      /::error file=src\/b\.js,line=2::Unresolved claude finding/,
    ],
    [
      'opencode',
      {
        AI_REVIEW_PROVIDERS: 'opencode',
        OPENCODE_API_KEY: 'tok',
        OPENCODE_STEP_OUTCOME: 'failure',
        OPENCODE_QUOTA: 'true',
        FALLBACK_PROVIDER: 'muse',
        META_API_KEY: 'tok',
        MUSE_FALLBACK_STEP_OUTCOME: 'success',
      },
      {},
      opencodeThread,
      museSummary,
      /::error file=src\/c\.js,line=9::Unresolved opencode finding/,
    ],
    [
      'muse',
      {
        AI_REVIEW_PROVIDERS: 'muse',
        META_API_KEY: 'tok',
        MUSE_STEP_OUTCOME: 'failure',
        MUSE_QUOTA: 'true',
        FALLBACK_PROVIDER: 'opencode',
        OPENCODE_API_KEY: 'tok',
        OPENCODE_FALLBACK_STEP_OUTCOME: 'success',
      },
      {},
      museThread,
      opencodeSummary,
      /::error file=src\/c\.js,line=9::Unresolved muse finding/,
    ],
  ];
  for (const [name, env, execution, thread, backupSummary, findingPattern] of cases) {
    const waited = wait({ env, execution, threads: [pageWith([thread])] });
    assert.equal(waited.status, 0, name);
    assert.match(waited.output, /primary-results=.*"state":"findings"/, name);
    assert.doesNotMatch(waited.output, /"state":"quota"/, name);
    assert.doesNotMatch(waited.output, /fallback-should-run/, name);

    const checked = check({
      env,
      execution,
      comments: [[[backupSummary]]],
      threads: [pageWith([thread])],
    });
    assert.equal(checked.status, 1, name);
    assert.match(checked.stdout, findingPattern, name);

    const resolved = structuredClone(thread);
    resolved.isResolved = true;
    const quota = wait({ env, execution, threads: [pageWith([resolved])] });
    assert.equal(quota.status, 0, name);
    assert.match(quota.output, /primary-results=.*"state":"quota"/, name);
    assert.match(quota.output, /fallback-should-run=true/, name);
  }

  const readError = wait({
    env: {
      AI_REVIEW_PROVIDERS: 'opencode',
      OPENCODE_API_KEY: 'tok',
      OPENCODE_STEP_OUTCOME: 'failure',
      OPENCODE_QUOTA: 'true',
      FALLBACK_PROVIDER: 'muse',
      META_API_KEY: 'tok',
    },
    failThreads: true,
  });
  assert.notEqual(readError.status, 0);
  assert.doesNotMatch(readError.output, /"state":"quota"/);
});
