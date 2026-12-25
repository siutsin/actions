import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const { IMAGE, VERSION, BUILD_TAG, DIGEST, HOME } = process.env;
const { LATEST_FOR_SHA, DEFAULT_BRANCH, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN } = process.env;
delete process.env.GH_TOKEN;
const file = join(HOME, '.docker', 'config.json');
const image = `docker://${IMAGE}`;
const tag = (name) =>
  execFileSync(
    'skopeo',
    ['copy', '--all', '--preserve-digests', '--authfile', file, `${image}@${DIGEST}`, `${image}:${name}`],
    { stdio: 'inherit' },
  );

// Treat v1.2.3 and 1.2.3 as one series. Commit IDs and prereleases have no stable ordering.
const stable = /^([a-zA-Z][\w-]*-)?v?(\d+\.\d+\.\d+)$/;
const current = stable.exec(VERSION);
const pinned = LATEST_FOR_SHA === 'true' && /^[0-9a-f]{40}$/.test(VERSION);
if (pinned) {
  // A queued run may hold an older pin. Compare caller commits, not upstream hashes.
  const ref = `repos/${GITHUB_REPOSITORY}/git/ref/heads/${DEFAULT_BRANCH}`;
  const tip = execFileSync('gh', ['api', ref, '--jq', '.object.sha'], {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN },
  }).trim();
  if (!tip || tip !== GITHUB_SHA) throw new Error('The run commit is no longer the default branch tip');
}
if (BUILD_TAG) tag(BUILD_TAG);
if (pinned) tag('latest');
if (current) {
  const { Tags } = JSON.parse(execFileSync('skopeo', ['list-tags', '--authfile', file, image]));
  const newer = (Tags ?? []).some((name) => {
    const other = stable.exec(name);
    return other && other[1] === current[1] && other[2].localeCompare(current[2], 'en', { numeric: true }) > 0;
  });
  if (!newer) tag('latest');
}
tag(VERSION);
