import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const image = 'ghcr.io/owner/app';
const sha = '2a30fdce45cd8abe4cf8d705b656824fd9dd3a0f';
for (const [version, tags, latest, build = '', LATEST = 'auto'] of [
  ['1.2.3', null, true],
  ['v1.2.9', ['v1.2.10'], false],
  ['1.2.3', ['v1.3.0'], false],
  ['v1.2.3', ['1.2.3'], true, 'v1.2.3-123-1'],
  ['jung2bot-v1.2.3', ['other-v9.0.0', 'jung2bot-v1.2.4-rc.1', 'latest'], true],
  ['jung2bot-1.2.3', ['jung2bot-v2.0.0'], false],
  ['jung2bot-1.2.3-rc.1', [], false],
  [sha, [], false],
  ['1.2.3-rc.1', ['1.3.0'], true, '', 'always'],
  ['1.2.3', [], false, '', 'never'],
]) {
  test(`tags ${version} after ${JSON.stringify(tags)} and latest ${LATEST} with the version last`, () => {
    const { status, log } = runOnFakeRunner(join(import.meta.dirname, 'tag.js'), {
      env: { IMAGE: image, VERSION: version, BUILD_TAG: build, LATEST, DIGEST: 'sha256:abc' },
      setup(path) {
        writeFileSync(
          path('bin/skopeo'),
          `#!${process.execPath}
if (process.argv[2] === 'list-tags') console.log('${JSON.stringify({ Tags: tags })}');
else require('node:fs').appendFileSync('${path('log')}', process.argv.slice(2).join(' ') + '\\n');
`,
          { mode: 0o755 },
        );
      },
    });
    assert.equal(status, 0);
    assert.deepEqual(
      log,
      [build, latest && 'latest', version]
        .filter(Boolean)
        .map(
          (name) =>
            `copy --all --preserve-digests --authfile /home/.docker/config.json docker://${image}@sha256:abc docker://${image}:${name}`,
        ),
    );
  });
}

for (const [tip, success] of [
  ['current', true],
  ['stale', false],
  ['', false],
]) {
  test(`only promotes a pinned SHA at the default branch tip: ${tip || 'empty response'}`, () => {
    const { status, log } = runOnFakeRunner(join(import.meta.dirname, 'tag.js'), {
      env: {
        IMAGE: image,
        VERSION: sha,
        DIGEST: 'sha256:abc',
        LATEST: 'auto',
        LATEST_FOR_SHA: 'true',
        BUILD_TAG: `${sha}-123-1`,
        GITHUB_REPOSITORY: 'owner/images',
        GITHUB_SHA: 'current',
        GH_TOKEN: 'fixture',
      },
      setup(path) {
        writeFileSync(
          path('bin/gh'),
          `#!${process.execPath}
require('node:fs').appendFileSync('${path('log')}',process.argv.slice(2).join(' ') + '\\n');
if (process.env.GH_TOKEN !== 'fixture') process.exit(1);
console.log('${tip}');
`,
          { mode: 0o755 },
        );
        writeFileSync(
          path('bin/skopeo'),
          `#!${process.execPath}
if (process.env.GH_TOKEN) process.exit(1);
require('node:fs').appendFileSync('${path('log')}',process.argv.at(-1) + '\\n');
`,
          { mode: 0o755 },
        );
      },
    });
    assert.equal(status, success ? 0 : 1);
    assert.deepEqual(log, [
      'api repos/owner/images/commits/HEAD --jq .sha',
      ...(success ? [`${sha}-123-1`, 'latest', sha].map((name) => `docker://${image}:${name}`) : []),
    ]);
  });
}
