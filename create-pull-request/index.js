import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

const { env } = process;
const token = env.INPUT_GITHUB_TOKEN;
const auth = Buffer.from(`x-access-token:${token}`).toString('base64');
console.log(`::add-mask::${auth}`);

const branch = env.INPUT_BRANCH;
const base = env.GITHUB_REF_NAME;
if (env.GITHUB_REF !== `refs/heads/${base}`) throw new Error('Run this action on a branch, which becomes the base');
if (branch === base) throw new Error('branch must differ from the base');

const lines = (text) => text.split('\n').flatMap((line) => line.trim() || []);
const git = (args, extra) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...env, ...extra },
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
git(['check-ref-format', '--branch', branch]);

// A separate index leaves the files and the index of the job as they are.
const index = { GIT_INDEX_FILE: join(mkdtempSync(join(env.RUNNER_TEMP, 'pr-')), 'index') };
git(['read-tree', 'HEAD'], index);
git(['add', '--all', '--', ...lines(env.INPUT_ADD_PATHS)], index);
const tree = git(['write-tree'], index);

// Git reads the token from the environment, so that it is not in the arguments or on the disk.
// The empty value first removes the header that actions/checkout may have stored.
const header = `http.${env.GITHUB_SERVER_URL}/.extraheader`;
const remote = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: header,
  GIT_CONFIG_VALUE_0: '',
  GIT_CONFIG_KEY_1: header,
  GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${auth}`,
};
const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
const ref = `refs/heads/${branch}`;
const [old] = git(['ls-remote', url, ref], remote).split('\t');
// The lease fails if somebody else changed the branch in the meantime.
const push = (source) => git(['push', '--quiet', `--force-with-lease=${ref}:${old}`, url, `${source}:${ref}`], remote);

function finish(operation, number = '') {
  console.log(`${operation} ${number}`);
  appendFileSync(env.GITHUB_OUTPUT, `operation=${operation}\nnumber=${number}\n`);
}

function publish() {
  if (old) git(['fetch', '--quiet', '--no-tags', '--depth=1', url, old], remote);
  const pushed = !old || git(['rev-parse', `${old}^{tree}`]) !== tree;
  if (pushed) {
    const commit = git(['commit-tree', tree, '-p', 'HEAD', '-m', env.INPUT_COMMIT_MESSAGE.trim()], {
      GIT_AUTHOR_NAME: env.GITHUB_ACTOR,
      GIT_AUTHOR_EMAIL: `${env.GITHUB_ACTOR_ID}+${env.GITHUB_ACTOR}@users.noreply.github.com`,
      GIT_COMMITTER_NAME: 'github-actions[bot]',
      GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
    });
    push(commit);
  }

  const input = (body) => (body ? ['--input', '-'] : []);
  const api = (method, path, body) =>
    JSON.parse(
      execFileSync('gh', ['api', '--method', method, `repos/${env.GITHUB_REPOSITORY}/${path}`, ...input(body)], {
        encoding: 'utf8',
        env: { ...env, GH_TOKEN: token },
        input: JSON.stringify(body),
        stdio: ['pipe', 'pipe', 'inherit'],
      }),
    );
  const text = { title: env.INPUT_TITLE, body: env.INPUT_BODY };
  const query = new URLSearchParams({ state: 'open', base, head: `${env.GITHUB_REPOSITORY_OWNER}:${branch}` });
  const [open] = api('GET', `pulls?${query}`);
  const { number } = open
    ? api('PATCH', `pulls/${open.number}`, text)
    : api('POST', 'pulls', { ...text, base, head: branch });
  const labels = lines(env.INPUT_LABELS);
  if (labels.length) api('POST', `issues/${number}/labels`, { labels });
  finish(open ? (pushed ? 'updated' : 'unchanged') : 'created', number);
}

if (tree !== git(['rev-parse', 'HEAD^{tree}'])) publish();
else if (old) {
  // GitHub closes the PR of a deleted branch, so nobody can merge an outdated change.
  push('');
  finish('closed');
} else finish('none');
