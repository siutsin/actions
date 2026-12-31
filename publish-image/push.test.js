import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const digest = 'sha256:3f4fd586ef426e8fc33d108ea8280de33e5cffcb58ce63421f973b0ceab5f872';

function push(overrides) {
  const env = {
    IMAGE: 'ghcr.io/Owner/Repo/App',
    VERSION: 'v1.2.3',
    ARCHIVE: '/image.tar',
    GITHUB_ACTOR: 'actor',
    GH_TOKEN: 'fixture-password',
    LATEST: 'auto',
    STATUS: '404',
    ERROR: 'MANIFEST_UNKNOWN',
    ...overrides,
  };
  return runOnFakeRunner(join(import.meta.dirname, 'push.js'), {
    env,
    setup(path) {
      env.GITHUB_OUTPUT = path('output');
      env.NODE_OPTIONS = `--require=${path('registry.cjs')}`;
      writeFileSync(path('log'), '');
      writeFileSync(
        path('registry.cjs'),
        `
const { STATUS, ERROR, AUTH } = process.env;
global.fetch = async (url, {headers}) => {
  if (url.startsWith('https://ghcr.io/token?')) {
    return Response.json({ token: AUTH ? '' : 'fixture-bearer' }, {status: Number(AUTH || 200)});
  }
  require('node:assert').equal(headers.Accept.split(', ').length, 4);
  require('node:assert').equal(headers.Authorization, 'Bearer fixture-bearer');
  require('node:assert').equal(url, 'https://ghcr.io/v2/owner/repo/app/manifests/v1.2.3');
  return Response.json({errors: ERROR ? [{code: ERROR}] : undefined}, {status: Number(STATUS)});
};
`,
      );
      writeFileSync(
        path('bin/skopeo'),
        `#!${process.execPath}
if (process.env.GH_TOKEN) process.exit(1);
require('node:fs').appendFileSync('${path('log')}', process.argv.slice(2).join(' ') + '\\n');
if (process.argv[2] === 'inspect') {
  const convertedBytes = '{"mediaType":"application/vnd.oci.image.index.v1+json"}';
  const listBytes = '{"schemaVersion":2,"mediaType":"application/vnd.docker.distribution.manifest.list.v2+json","manifests":[]}';
  process.stdout.write(process.argv.at(-1).endsWith('converted.tar') ? convertedBytes : listBytes);
} else process.stdout.write('{}');
`,
        { mode: 0o755 },
      );
    },
  });
}

for (const overrides of [
  {},
  { ERROR: 'NAME_UNKNOWN' },
  { STATUS: '200', OVERWRITE: 'true', BUILD_TAG: 'v1.2.3-123-1' },
]) {
  test(`pushes by digest for ${JSON.stringify(overrides)}`, () => {
    const { status, log, read, stderr } = push(overrides);
    assert.equal(status, 0, stderr);
    const output = read('output');
    const home = output.split('\n')[0].slice(5);
    assert.match(home, /^\/temp\/ghcr-\w+$/);
    const credentials = JSON.parse(read(`${home}/.docker/config.json`));
    assert.equal(Buffer.from(credentials.auths['ghcr.io'].auth, 'base64').toString(), 'actor:fixture-password');
    assert.equal(output, `home=${home}\nimage=ghcr.io/owner/repo/app\ndigest=${digest}\n`);
    assert.deepEqual(log, [
      `copy --all oci-archive:/image.tar oci-archive:${home}/converted.tar`,
      `inspect --raw oci-archive:${home}/converted.tar`,
      `copy --all --preserve-digests --authfile ${home}/.docker/config.json oci-archive:${home}/converted.tar docker://ghcr.io/owner/repo/app@${digest}`,
    ]);
  });
}

for (const [options, message] of [
  [{ IMAGE: 'example.org/owner/app' }, /GHCR image/],
  [{ LATEST_FOR_SHA: 'true', VERSION: 'abc1234' }, /full lowercase/],
  [{ LATEST_FOR_SHA: 'true', VERSION: 'A'.repeat(40) }, /full lowercase/],
  [{ LATEST: '' }, /latest must be/],
  [{ LATEST: 'always', LATEST_FOR_SHA: 'true', VERSION: 'a'.repeat(40) }, /requires latest: auto/],
  [{ VERSION: 'latest' }, /version tag/],
  [{ BUILD_TAG: 'latest' }, /version-run/],
  [{ BUILD_TAG: 'v1.2.3-other' }, /version-run/],
  [{ BUILD_TAG: 'bad/tag' }, /version-run/],
  [{ AUTH: '401' }, /authentication failed/],
  [{ AUTH: '200' }, /did not return a token/],
  [{ STATUS: '200' }, /already exists/],
  [{ STATUS: '403', OVERWRITE: 'true' }, /HTTP 403/],
  [{ ERROR: 'DENIED' }, /Unexpected GHCR/],
  [{ ERROR: '' }, /Unexpected GHCR/],
]) {
  test(`rejects ${JSON.stringify(options)} before pushing`, () => {
    const { status, stderr, log, read } = push(options);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /fixture-password|fixture-bearer/);
    assert.deepEqual(log, ['']);
    assert.equal(read('output'), null);
  });
}
