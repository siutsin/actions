import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const digests = {
  ociList: 'sha256:717a5cc9d56e7df15d11e4e94ad0b4478f6879ff0925945e2966f87f7d069ea6',
  dockerList: 'sha256:5d180e8c85a539ee4eb88837581e0759ed5bdedf72dc80d0ddba64bc800866e4',
  dockerSingle: 'sha256:9c70ffaa1e06350b6bdf959e8c3e87efa383b2808d2584a8cee2a12ab49d9dd3',
  ociSingle: 'sha256:6ece6defe7067e1c5455a7720c1189ad30f7f8efe78587bd7c06e64a80fe7770',
  omittedList: 'sha256:cf4c42c557c39823449a4262397a055b8e771692e26d2bbccba778ae3121e43e',
  zstdList: 'sha256:79d962f38448e05e18577140e277b0c1423afd96b8063bf0c6d635352c4fe485',
};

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
  const modes = {
    'oci-list': ['{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:aaa"}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:aaa"}]}'],
    'oci-single': ['{"schemaVersion":2,"layers":[]}', '{"schemaVersion":2,"layers":[]}'],
    'docker-convert': ['{"mediaType":"application/vnd.docker.distribution.manifest.list.v2+json","manifests":[{"digest":"sha256:aaa"}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:aaa"}]}'],
    'docker-keep': ['{"mediaType":"application/vnd.docker.distribution.manifest.list.v2+json","manifests":[{"digest":"sha256:aaa"}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:bbb"}]}'],
    'docker-single': ['{"mediaType":"application/vnd.docker.distribution.manifest.v2+json","layers":[]}', '{"mediaType":"application/vnd.oci.image.manifest.v1+json","layers":[]}'],
    'omitted-convert': ['{"manifests":[{"digest":"sha256:aaa"}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:aaa"}]}'],
    'omitted-keep': ['{"manifests":[{"digest":"sha256:aaa"}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"digest":"sha256:bbb"}]}'],
    'zstd-normalised': ['{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"mediaType":"application/vnd.oci.image.manifest.v1+json","digest":"sha256:aaa","platform":{"architecture":"amd64","os":"linux"}}]}', '{"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[{"mediaType":"application/vnd.oci.image.manifest.v1+json","digest":"sha256:aaa","platform":{"architecture":"amd64","os":"linux"},"annotations":{"io.github.containers.compression.zstd":"true"}}]}'],
  };
  const [original, converted] = modes[process.env.MODE || 'oci-list'];
  process.stdout.write(process.argv.at(-1).endsWith('converted.tar') ? converted : original);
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
    assert.equal(output, `home=${home}\nimage=ghcr.io/owner/repo/app\ndigest=${digests.ociList}\n`);
    assert.deepEqual(log, [
      'inspect --raw oci-archive:/image.tar',
      `copy --all oci-archive:/image.tar oci-archive:${home}/converted.tar`,
      `inspect --raw oci-archive:${home}/converted.tar`,
      `copy --all --preserve-digests --authfile ${home}/.docker/config.json oci-archive:${home}/converted.tar docker://ghcr.io/owner/repo/app@${digests.ociList}`,
    ]);
  });
}

for (const [mode, digest, convertedUsed] of [
  ['docker-convert', digests.ociList, true],
  ['docker-keep', digests.dockerList, false],
  ['docker-single', digests.dockerSingle, false],
  ['oci-single', digests.ociSingle, true],
  ['omitted-convert', digests.ociList, true],
  ['omitted-keep', digests.omittedList, false],
  ['zstd-normalised', digests.zstdList, true],
]) {
  test(`publishes the ${convertedUsed ? 'converted copy' : 'original'} for ${mode}`, () => {
    const { status, log, read, stderr } = push({ MODE: mode });
    assert.equal(status, 0, stderr);
    const output = read('output');
    const home = output.split('\n')[0].slice(5);
    const source = convertedUsed ? `oci-archive:${home}/converted.tar` : 'oci-archive:/image.tar';
    assert.equal(output, `home=${home}\nimage=ghcr.io/owner/repo/app\ndigest=${digest}\n`);
    const expected = [
      'inspect --raw oci-archive:/image.tar',
      `copy --all oci-archive:/image.tar oci-archive:${home}/converted.tar`,
      `inspect --raw oci-archive:${home}/converted.tar`,
    ];
    expected.push(
      `copy --all --preserve-digests --authfile ${home}/.docker/config.json ${source} docker://ghcr.io/owner/repo/app@${digest}`,
    );
    assert.deepEqual(log, expected);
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
