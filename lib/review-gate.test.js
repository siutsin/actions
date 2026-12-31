import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { botName, isAllowedBotUser, parseBots, parseRoles, pullRequestSkipReason, reporting } from './review-gate.js';

const workflowPath = '.github/workflows/claude.yaml';
const user = { type: 'User', login: 'me' };
const bot = { type: 'Bot', login: 'renovate[bot]' };
const pr = (fields) => ({
  url: 'u',
  user,
  author_association: 'OWNER',
  draft: false,
  head: { repo: { full_name: 'me/repo' } },
  ...fields,
});

// Name, expected reason or null, PR, options.
const cases = [
  ['owner PR', null, pr()],
  ['collaborator PR by default', /not allowed/, pr({ author_association: 'COLLABORATOR' })],
  [
    'collaborator PR if allowed',
    null,
    pr({ author_association: 'COLLABORATOR' }),
    { roles: ['OWNER', 'COLLABORATOR'] },
  ],
  [
    'contributor PR',
    /not allowed/,
    pr({ author_association: 'CONTRIBUTOR' }),
    { roles: ['OWNER', 'MEMBER', 'COLLABORATOR'] },
  ],
  ['PR by an allowed bot', null, pr({ user: bot, author_association: 'CONTRIBUTOR' }), { bots: ['renovate'] }],
  ['owner push to a bot PR', /not allowed/, pr({ user: bot, author_association: 'CONTRIBUTOR' })],
  [
    'user with the name of an allowed bot',
    /not allowed/,
    pr({ user: { type: 'User', login: 'renovate' }, author_association: 'NONE' }),
    { bots: ['renovate'] },
  ],
  ['fork', /fork/, pr({ head: { repo: { full_name: 'me/fork' } } })],
  ['deleted fork', /fork/, pr({ head: { repo: null } })],
  ['draft', /draft/, pr({ draft: true })],
  ['draft if allowed', null, pr({ draft: true }), { drafts: true }],
  ['changed calling workflow', /changes \.github/, pr(), { files: ['README.md', workflowPath] }],
  ['similar file name', null, pr(), { files: [`${workflowPath}.bak`] }],
  ['listed file name in a folder', /changes a\/AGENTS\.md/, pr(), { files: ['a/AGENTS.md'], stop: ['AGENTS.md'] }],
  ['listed path', /changes a\/b/, pr(), { files: ['a/b'], stop: ['a/b'] }],
  ['listed path in another folder', null, pr(), { files: ['c/a/b'], stop: ['a/b'] }],
];

for (const [
  name,
  want,
  thePr,
  { files = ['README.md'], roles = ['OWNER'], bots = [], drafts, stop = [] } = {},
] of cases) {
  test(name, () => {
    const got = pullRequestSkipReason({
      pr: thePr,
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

test('bot names lose case and suffix', () => {
  assert.equal(botName('Renovate[bot]'), 'renovate');
  assert.equal(botName('renovate'), 'renovate');
});

test('only allowed bots of type Bot pass', () => {
  assert.equal(isAllowedBotUser(bot, ['renovate']), true);
  assert.equal(isAllowedBotUser(bot, []), false);
  assert.equal(isAllowedBotUser({ type: 'User', login: 'renovate' }, ['renovate']), false);
});

test('changedFiles lists names and previous names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-gate-'));
  try {
    writeFileSync(join(dir, 'gh'), "#!/bin/sh\necho 'a.js'\necho 'old.js'\n", { mode: 0o755 });
    const script = join(dir, 'run.mjs');
    writeFileSync(
      script,
      `import { changedFiles } from ${JSON.stringify(join(import.meta.dirname, 'review-gate.js'))};\nconsole.log(changedFiles('u').join(','));\n`,
    );
    const { status, stdout } = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}` },
    });
    assert.equal(status, 0);
    assert.equal(stdout.trim(), 'a.js,old.js');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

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
