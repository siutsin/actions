import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tagDigest } from '../lib/tag-digest.js';

const { IMAGE, VERSION, BUILD_TAG, DIGEST, HOME } = process.env;
const { LATEST, LATEST_FOR_SHA, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN } = process.env;
delete process.env.GH_TOKEN;
const file = join(HOME, '.docker', 'config.json');
const auth = JSON.parse(readFileSync(file, 'utf8')).auths?.['ghcr.io']?.auth;
const [host, ...path] = IMAGE.split('/');

// Treat v1.2.3 and 1.2.3 as one series. Commit IDs and prereleases have no stable ordering.
const stable = /^([a-zA-Z][\w-]*-)?v?(\d+\.\d+\.\d+)$/;
const current = stable.exec(VERSION);
const pinned = LATEST_FOR_SHA === 'true';
if (pinned) {
  // A queued run may hold an older pin. Compare caller commits, not upstream hashes.
  const ref = `repos/${GITHUB_REPOSITORY}/commits/HEAD`;
  const tip = execFileSync('gh', ['api', ref, '--jq', '.sha'], {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN },
  }).trim();
  if (!tip || tip !== GITHUB_SHA) throw new Error('The run commit is no longer the default branch tip');
}
const tags = [];
if (BUILD_TAG) tags.push(BUILD_TAG);
if (pinned || LATEST === 'always') tags.push('latest');
else if (current && LATEST === 'auto') {
  const { Tags } = JSON.parse(execFileSync('skopeo', ['list-tags', '--authfile', file, `docker://${IMAGE}`]));
  const newer = (Tags ?? []).some((name) => {
    const other = stable.exec(name);
    return other && other[1] === current[1] && other[2].localeCompare(current[2], 'en', { numeric: true }) > 0;
  });
  if (!newer) tags.push('latest');
}
tags.push(VERSION);
await tagDigest(`https://${host}`, path.join('/'), DIGEST, tags, auth);
