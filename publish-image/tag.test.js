import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

const image = 'ghcr.io/owner/app';
const sha = '2a30fdce45cd8abe4cf8d705b656824fd9dd3a0f';
const auth = Buffer.from('actor:fixture-password').toString('base64');
const body = '{"schemaVersion":2,"mediaType":"application/vnd.oci.image.index.v1+json","manifests":[]}';
const bodyHash = createHash('sha256').update(body).digest('hex');
const digest = `sha256:${bodyHash}`;
const indexType = 'application/vnd.oci.image.index.v1+json';

function runTag(overrides, config, tags, tip) {
  const stored = (config ?? { auths: { 'ghcr.io': { auth } } }).auths?.['ghcr.io']?.auth;
  const env = {
    IMAGE: image,
    VERSION: sha,
    DIGEST: digest,
    LATEST: 'auto',
    EXPECTED_AUTH: stored ?? '',
    ...overrides,
  };
  return runOnFakeRunner(join(import.meta.dirname, 'tag.js'), {
    env,
    setup(path) {
      env.FAKE_LOG = path('log');
      env.NODE_OPTIONS = `--require=${path('registry.cjs')}`;
      writeFileSync(
        path('registry.cjs'),
        `
const assert = require('node:assert');
const { appendFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { TOKEN_STATUS, TOKEN_VALUE, GET_STATUS, GET_TYPE, PUT_STATUS, EXPECTED_AUTH } = process.env;
const log = (line) => appendFileSync(process.env.FAKE_LOG, line + '\\n');
const bytes = new TextEncoder().encode(${JSON.stringify(body)});
global.fetch = async (url, options = {}) => {
  if (process.env.GH_TOKEN) throw new Error('GH_TOKEN leaked to fetch');
  const headers = options.headers || {};
  if (url.includes('/token?')) {
    assert.equal(headers.Authorization, 'Basic ' + EXPECTED_AUTH);
    log('token');
    return Response.json(TOKEN_VALUE === '' ? {} : { token: 'fixture-token' }, { status: Number(TOKEN_STATUS || 200) });
  }
  assert.ok(url.startsWith('https://ghcr.io/v2/owner/app/manifests/'), url);
  assert.equal(headers.Authorization, EXPECTED_AUTH ? 'Bearer fixture-token' : undefined);
  const ref = url.split('/manifests/')[1];
  if (options.method === 'PUT') {
    assert.equal(headers['Content-Type'], GET_TYPE || '${indexType}');
    log('PUT ' + ref + ' ' + createHash('sha256').update(Buffer.from(options.body)).digest('hex'));
    return new Response(null, { status: Number(PUT_STATUS || 201) });
  }
  assert.equal(headers.Accept.split(', ').length, 4);
  log('GET ' + ref);
  if (GET_STATUS) return Response.json({ errors: [{ code: 'MANIFEST_UNKNOWN' }] }, { status: Number(GET_STATUS) });
  return new Response(bytes, { headers: GET_TYPE === '' ? {} : { 'Content-Type': GET_TYPE || '${indexType}' } });
};
`,
      );
      mkdirSync(path('home/.docker'), { recursive: true });
      writeFileSync(path('home/.docker/config.json'), JSON.stringify(config ?? { auths: { 'ghcr.io': { auth } } }));
      writeFileSync(
        path('bin/skopeo'),
        `#!${process.execPath}
if (process.env.GH_TOKEN) process.exit(1);
if (process.argv[2] === 'list-tags') console.log('${JSON.stringify({ Tags: tags === undefined ? [] : tags })}');
`,
        { mode: 0o755 },
      );
      if (tip !== undefined) {
        writeFileSync(
          path('bin/gh'),
          `#!${process.execPath}
require('node:fs').appendFileSync('${path('log')}',process.argv.slice(2).join(' ') + '\\n');
if (process.env.GH_TOKEN !== 'fixture') process.exit(1);
console.log('${tip}');
`,
          { mode: 0o755 },
        );
      }
    },
  });
}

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
    const { status, stderr, log } = runTag({ VERSION: version, BUILD_TAG: build, LATEST }, undefined, tags);
    assert.equal(status, 0, stderr);
    assert.deepEqual(log, [
      'token',
      `GET ${digest}`,
      ...[build, latest && 'latest', version].filter(Boolean).map((name) => `PUT ${name} ${bodyHash}`),
    ]);
  });
}

for (const [tip, success] of [
  ['current', true],
  ['stale', false],
  ['', false],
]) {
  test(`only promotes a pinned SHA at the default branch tip: ${tip || 'empty response'}`, () => {
    const { status, stderr, log } = runTag(
      {
        LATEST_FOR_SHA: 'true',
        BUILD_TAG: `${sha}-123-1`,
        GITHUB_REPOSITORY: 'owner/images',
        GITHUB_SHA: 'current',
        GH_TOKEN: 'fixture',
      },
      undefined,
      [],
      tip,
    );
    assert.equal(status, success ? 0 : 1, stderr);
    assert.deepEqual(log, [
      'api repos/owner/images/commits/HEAD --jq .sha',
      ...(success
        ? ['token', `GET ${digest}`, ...[`${sha}-123-1`, 'latest', sha].map((name) => `PUT ${name} ${bodyHash}`)]
        : []),
    ]);
  });
}

for (const [overrides, message] of [
  [{ TOKEN_STATUS: '401' }, /registry token request failed \(HTTP 401\)/],
  [{ TOKEN_VALUE: '' }, /registry did not return a token/],
  [{ GET_STATUS: '404' }, new RegExp(`registry returned HTTP 404 for ${digest}`)],
  [{ GET_TYPE: '' }, new RegExp(`registry returned no content type for ${digest}`)],
  [{ PUT_STATUS: '403' }, new RegExp(`tagging ${digest} as ${sha} failed \\(HTTP 403\\)`)],
  [{ DIGEST: `sha256:${'0'.repeat(64)}` }, new RegExp(`registry returned ${digest} for sha256:${'0'.repeat(64)}`)],
]) {
  test(`fails tagging when the registry returns ${message}`, () => {
    const { status, stderr } = runTag(overrides, undefined, []);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /fixture/);
  });
}

for (const config of [{}, { auths: {} }, { auths: { 'ghcr.io': {} } }]) {
  test(`tags without credentials when the docker config has none: ${JSON.stringify(config)}`, () => {
    const { status, stderr, log } = runTag({}, config, []);
    assert.equal(status, 0, stderr);
    assert.deepEqual(log, [`GET ${digest}`, `PUT ${sha} ${bodyHash}`]);
  });
}
