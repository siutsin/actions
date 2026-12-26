import child from 'node:child_process';

const repo = process.env.GITHUB_REPOSITORY;
const label = 'autorelease: pending';

function gh(...args) {
  return JSON.parse(
    child.execFileSync('gh', args, {
      encoding: 'utf8',
      env: { ...process.env, GH_TOKEN: process.env.INPUT_GITHUB_TOKEN },
    }),
  );
}

export function mergeReleasePr() {
  const results = gh(
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--label',
    label,
    '--limit',
    '1',
    '--json',
    'number',
  );
  if (!Array.isArray(results)) throw new Error('Invalid PR list.');
  if (!results.length) {
    console.log('No pending release PR.');
    return;
  }
  const { number } = results[0];
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid PR number.');
  const path = `repos/${repo}/pulls/${number}`;
  const pr = gh('api', path);
  const sha = pr.head.sha;
  if (typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error('Invalid head commit.');
  const files = gh('api', `${path}/files`);
  const current = gh('api', path);
  if (
    current.number !== number ||
    current.state !== 'open' ||
    current.head.sha !== sha ||
    !current.labels.some((item) => item.name === label) ||
    ![repo.split('/')[0], 'github-actions[bot]'].includes(current.user.login)
  ) {
    throw new Error('The PR changed or failed the release checks.');
  }
  const names = new Set(
    files.map((file) => {
      if (!['added', 'modified'].includes(file.status) || file.previous_filename !== undefined)
        throw new Error('Unexpected file change.');
      return file.filename;
    }),
  );
  if (
    files.length !== current.changed_files ||
    names.size !== files.length ||
    !names.delete('CHANGELOG.md') ||
    [...names].some((name) => name !== '.release-please-manifest.json')
  )
    throw new Error('Unexpected release files.');
  const result = gh('api', '--method', 'PUT', `${path}/merge`, '-f', 'merge_method=squash', '-f', `sha=${sha}`);
  if (result.merged !== true) throw new Error('GitHub did not merge the PR.');
}
