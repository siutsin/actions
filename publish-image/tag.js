import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const { IMAGE, VERSION, BUILD_TAG, DIGEST, DOCKER_CONFIG } = process.env;
const file = join(DOCKER_CONFIG, 'config.json');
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
if (BUILD_TAG) tag(BUILD_TAG);
if (current) {
  const { Tags } = JSON.parse(execFileSync('skopeo', ['list-tags', '--authfile', file, image]));
  const newer = (Tags ?? []).some((name) => {
    const other = stable.exec(name);
    return other && other[1] === current[1] && other[2].localeCompare(current[2], 'en', { numeric: true }) > 0;
  });
  if (!newer) tag('latest');
}
tag(VERSION);
