import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { shouldRun } from './should-run.js';

const workflowPath = '.github/workflows/claude.yaml';
const pr = (login = 'me', fullName = 'me/repo') => ({
  pull_request: { url: 'u', user: { login }, head: { repo: { full_name: fullName } } },
});
const by = (author_association, fields) => ({ author_association, ...fields });

const cases = [
  ['owner PR', true, 'pull_request', pr(), { files: [workflowPath, 'README.md'] }],
  ['only the calling workflow', false, 'pull_request', pr(), { files: [workflowPath] }],
  ['similar file name', true, 'pull_request', pr(), { files: [`${workflowPath}.bak`] }],
  ['other author', false, 'pull_request', pr('you')],
  ['fork', false, 'pull_request', pr('me', 'me/fork')],
  ['deleted fork', false, 'pull_request', { pull_request: { user: { login: 'me' }, head: { repo: null } } }],
  ['Renovate push', false, 'pull_request', pr(), { actor: 'renovate[bot]' }],
  ['owner comment', true, 'pull_request_review_comment', { comment: by('OWNER', { body: '@Claude why?' }) }],
  ['comment without mention', false, 'pull_request_review_comment', { comment: by('OWNER', { body: 'claude, why?' }) }],
  ['comment by other', false, 'pull_request_review_comment', { comment: by('NONE', { body: '@claude' }) }],
  ['owner review', true, 'pull_request_review', { review: by('OWNER', { body: '@claude' }) }],
  ['review by other', false, 'pull_request_review', { review: by('NONE', { body: '@claude' }) }],
  ['review without text', false, 'pull_request_review', { review: by('OWNER', { body: null }) }],
  ['issue title', true, 'issues', { issue: by('OWNER', { title: '@claude', body: null }) }],
  ['issue body', true, 'issues', { issue: by('OWNER', { title: 'help', body: '@claude' }) }],
  ['issue by other', false, 'issues', { issue: by('NONE', { title: '@claude', body: '' }) }],
  ['other event', false, 'push', {}],
];

for (const [name, want, eventName, event, { files = ['README.md'], actor = 'me' } = {}] of cases) {
  test(name, () => {
    const got = shouldRun({
      eventName, event, actor, owner: 'me', repository: 'me/repo', workflowPath, changedFiles: () => files,
    });
    assert.equal(got, want);
  });
}

// Runs index.js with a fake gh, which checks its arguments and prints files, or fails without files.
function runIndex(files, actor = 'me') {
  const dir = mkdtempSync(join(tmpdir(), 'claude-review-'));
  try {
    const gh = join(dir, 'gh');
    writeFileSync(gh, `#!/bin/sh\n[ "$1 $2 $3" = 'api u/files --paginate' ] && [ -n '${files}' ] && echo '${files}'\n`);
    chmodSync(gh, 0o755);
    writeFileSync(join(dir, 'event.json'), JSON.stringify(pr()));
    writeFileSync(join(dir, 'output'), '');
    const { status } = spawnSync(process.execPath, [join(import.meta.dirname, 'index.js')], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_ACTOR: actor,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: join(dir, 'event.json'),
        GITHUB_OUTPUT: join(dir, 'output'),
        GITHUB_REPOSITORY: 'me/repo',
        GITHUB_REPOSITORY_OWNER: 'me',
        GITHUB_WORKFLOW_REF: 'me/repo/.github/workflows/review.yaml@refs/pull/1/merge',
      },
    });
    return { status, output: readFileSync(join(dir, 'output'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('index writes the output', () => {
  assert.deepEqual(runIndex('README.md'), { status: 0, output: 'should-run=true\n' });
});
test('index reads the actor', () => {
  assert.deepEqual(runIndex('README.md', 'renovate[bot]'), { status: 0, output: 'should-run=false\n' });
});
test('index reads the calling workflow path', () => {
  assert.deepEqual(runIndex('.github/workflows/review.yaml'), { status: 0, output: 'should-run=false\n' });
});
test('index fails if the file list fails', () => {
  assert.deepEqual(runIndex(''), { status: 1, output: '' });
});
