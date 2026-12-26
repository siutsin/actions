import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseBots, parseRoles, reporting, skipReason } from './skip-reason.js';

const workflowPath = '.github/workflows/claude.yaml';
const user = { type: 'User', login: 'me' };
const bot = { type: 'Bot', login: 'renovate[bot]' };
const pr = (fields) => ({
  sender: user,
  pull_request: {
    url: 'u',
    user,
    author_association: 'OWNER',
    draft: false,
    head: { repo: { full_name: 'me/repo' } },
    ...fields,
  },
});
const by = (author_association, body, title) => ({ user, author_association, body, title });

// Name, expected reason or null, event name, event, options.
const cases = [
  ['owner PR', null, 'pull_request', pr()],
  ['collaborator PR by default', /not allowed/, 'pull_request', pr({ author_association: 'COLLABORATOR' })],
  [
    'collaborator PR if allowed',
    null,
    'pull_request',
    pr({ author_association: 'COLLABORATOR' }),
    { roles: ['OWNER', 'COLLABORATOR'] },
  ],
  [
    'contributor PR',
    /not allowed/,
    'pull_request',
    pr({ author_association: 'CONTRIBUTOR' }),
    { roles: ['OWNER', 'MEMBER', 'COLLABORATOR'] },
  ],
  ['bot push to an owner PR', /the bot renovate\[bot\]/, 'pull_request', { ...pr(), sender: bot }],
  ['allowed bot push to an owner PR', null, 'pull_request', { ...pr(), sender: bot }, { bots: ['renovate'] }],
  [
    'PR by an allowed bot',
    null,
    'pull_request',
    { ...pr({ user: bot, author_association: 'CONTRIBUTOR' }), sender: bot },
    { bots: ['renovate'] },
  ],
  ['owner push to a bot PR', /not allowed/, 'pull_request', pr({ user: bot, author_association: 'CONTRIBUTOR' })],
  [
    'user with the name of an allowed bot',
    /not allowed/,
    'pull_request',
    pr({ user: { type: 'User', login: 'renovate' }, author_association: 'NONE' }),
    { bots: ['renovate'] },
  ],
  ['fork', /fork/, 'pull_request', pr({ head: { repo: { full_name: 'me/fork' } } })],
  ['deleted fork', /fork/, 'pull_request', pr({ head: { repo: null } })],
  ['draft', /draft/, 'pull_request', pr({ draft: true })],
  ['draft if allowed', null, 'pull_request', pr({ draft: true }), { drafts: true }],
  ['changed calling workflow', /changes \.github/, 'pull_request', pr(), { files: ['README.md', workflowPath] }],
  ['similar file name', null, 'pull_request', pr(), { files: [`${workflowPath}.bak`] }],
  [
    'listed file name in a folder',
    /changes a\/AGENTS\.md/,
    'pull_request',
    pr(),
    { files: ['a/AGENTS.md'], stop: ['AGENTS.md'] },
  ],
  ['listed path', /changes a\/b/, 'pull_request', pr(), { files: ['a/b'], stop: ['a/b'] }],
  ['listed path in another folder', null, 'pull_request', pr(), { files: ['c/a/b'], stop: ['a/b'] }],
  ['owner comment', null, 'pull_request_review_comment', { sender: user, comment: by('OWNER', '@Claude why?') }],
  [
    'comment without mention',
    /mention/,
    'pull_request_review_comment',
    { sender: user, comment: by('OWNER', 'claude, why?') },
  ],
  ['comment by other', /not allowed/, 'pull_request_review_comment', { sender: user, comment: by('NONE', '@claude') }],
  [
    'comment by a bot',
    /the bot renovate\[bot\]/,
    'pull_request_review_comment',
    { sender: bot, comment: by('OWNER', '@claude') },
  ],
  ['owner review', null, 'pull_request_review', { sender: user, review: by('OWNER', '@claude') }],
  ['review without text', /mention/, 'pull_request_review', { sender: user, review: by('OWNER', null) }],
  ['issue title', null, 'issues', { sender: user, issue: by('OWNER', null, '@claude') }],
  ['issue body', null, 'issues', { sender: user, issue: by('OWNER', '@claude', 'help') }],
  ['issue by other', /not allowed/, 'issues', { sender: user, issue: by('NONE', '', '@claude') }],
  ['other event', /not supported/, 'push', { sender: user }],
];

for (const [
  name,
  want,
  eventName,
  event,
  { files = ['README.md'], roles = ['OWNER'], bots = [], drafts, stop = [] } = {},
] of cases) {
  test(name, () => {
    const got = skipReason({
      eventName,
      event,
      repository: 'me/repo',
      workflowPath,
      allowedRoles: roles,
      allowedBots: bots,
      reviewDrafts: drafts,
      skipIfChanged: stop,
      changedFiles: () => files,
    });
    if (want) assert.match(got ?? 'null', want);
    else assert.equal(got, null);
  });
}

test('roles are split', () => {
  assert.deepEqual(parseRoles('OWNER\nMEMBER\n'), ['OWNER', 'MEMBER']);
  assert.deepEqual(parseRoles('OWNER, MEMBER'), ['OWNER', 'MEMBER']);
});
for (const text of ['', '\n', 'owner', 'CONTRIBUTOR', 'OWNER\nNONE']) {
  test(`roles reject ${JSON.stringify(text)}`, () => assert.throws(() => parseRoles(text), /allowed_roles must be/));
}

test('bots are split, without case and suffix', () => {
  assert.deepEqual(parseBots('Renovate[bot], otarubot'), ['renovate', 'otarubot']);
  assert.deepEqual(parseBots(''), []);
});

// Runs index.js with a fake gh, which checks its arguments and prints files, or fails without files.
function runIndex(files, env = {}, event = pr()) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-review-'));
  try {
    const gh = join(dir, 'gh');
    writeFileSync(gh, `#!/bin/sh\n[ "$1 $2 $3" = 'api u/files --paginate' ] && [ -n '${files}' ] && echo '${files}'\n`);
    chmodSync(gh, 0o755);
    writeFileSync(join(dir, 'event.json'), JSON.stringify(event));
    writeFileSync(join(dir, 'output'), '');
    const { status, stdout } = spawnSync(process.execPath, [join(import.meta.dirname, 'index.js')], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        ALLOWED_BOTS: '',
        ALLOWED_ROLES: 'OWNER',
        INLINE_COMMENTS: 'true',
        SKIP_IF_CHANGED: '',
        SUMMARY: 'always',
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: join(dir, 'event.json'),
        GITHUB_OUTPUT: join(dir, 'output'),
        GITHUB_REPOSITORY: 'me/repo',
        GITHUB_WORKFLOW_REF: 'me/repo/.github/workflows/review.yaml@refs/pull/1/merge',
        ...env,
      },
    });
    return { status, stdout, output: readFileSync(join(dir, 'output'), 'utf8').replace(/reporting=Post .*\n/, '') };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('tells Claude what to post', () => {
  assert.match(reporting('always', 'true'), /create_inline_comment.*summary.*even if/);
  assert.match(reporting('issues', 'true'), /create_inline_comment.*summary.*post nothing/);
  assert.match(reporting('never', 'true'), /create_inline_comment.*Do not post a summary/);
  assert.doesNotMatch(reporting('always', 'false') + reporting('issues', 'false'), /inline/);
});
for (const args of [
  ['never', 'false'],
  ['', 'true'],
  ['always', 'yes'],
  ['toString', 'true'],
]) {
  test(`rejects the settings ${args}`, () => assert.throws(() => reporting(...args), /summary must be/));
}

test('index reads the files that stop a review', () => {
  assert.match(runIndex('a/AGENTS.md', { SKIP_IF_CHANGED: 'AGENTS.md, go.mod' }).output, /should-run=false/);
});
test('index lets Claude run', () => {
  assert.deepEqual(runIndex('README.md'), { status: 0, stdout: '', output: 'should-run=true\nallowed-bots=\n' });
});
test('index gives the reason for a skip', () => {
  const { status, stdout, output } = runIndex('.github/workflows/review.yaml');
  assert.deepEqual({ status, output }, { status: 0, output: 'should-run=false\nallowed-bots=\n' });
  assert.match(stdout, /^::notice .*because the PR changes \.github\/workflows\/review\.yaml\.\n$/);
});
test('index reads the allowed roles', () => {
  assert.equal(runIndex('README.md', { ALLOWED_ROLES: 'MEMBER' }).output, 'should-run=false\nallowed-bots=\n');
});
test('index reads the allowed bots', () => {
  const event = { ...pr(), sender: bot };
  assert.equal(runIndex('README.md', {}, event).output, 'should-run=false\nallowed-bots=\n');
  assert.equal(
    runIndex('README.md', { ALLOWED_BOTS: 'renovate[bot], otarubot' }, event).output,
    'should-run=true\nallowed-bots=renovate,otarubot\n',
  );
});
test('index fails if the file list fails', () => {
  const { status, output } = runIndex('');
  assert.deepEqual({ status, output }, { status: 1, output: '' });
});
