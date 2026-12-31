import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const image = process.env.IMAGE.toLowerCase();
const { VERSION, BUILD_TAG, GH_TOKEN, GITHUB_ACTOR, ARCHIVE, OVERWRITE, RUNNER_TEMP, GITHUB_OUTPUT } = process.env;
delete process.env.GH_TOKEN;
if (!/^ghcr\.io\/[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/.test(image))
  throw new Error('Expected a GHCR image without a tag');
if (process.env.LATEST_FOR_SHA === 'true' && !/^[0-9a-f]{40}$/.test(VERSION))
  throw new Error('latest_for_sha requires a full lowercase 40-character commit ID');
if (!['auto', 'always', 'never'].includes(process.env.LATEST)) throw new Error('latest must be auto, always or never');
if (process.env.LATEST_FOR_SHA === 'true' && process.env.LATEST !== 'auto')
  throw new Error('latest_for_sha requires latest: auto');
const tag = /^\w[\w.-]{0,127}$/;
if (!tag.test(VERSION) || VERSION === 'latest') throw new Error('Expected a version tag');
if (
  BUILD_TAG &&
  (!tag.test(BUILD_TAG) ||
    !BUILD_TAG.startsWith(`${VERSION}-`) ||
    !/^\d+-\d+(-[a-f0-9]{7})?$/.test(BUILD_TAG.slice(VERSION.length + 1)))
)
  throw new Error('Expected version-run-attempt with an optional short commit ID');

const auth = Buffer.from(`${GITHUB_ACTOR}:${GH_TOKEN}`).toString('base64');
const name = image.slice('ghcr.io/'.length);
const response = await fetch(`https://ghcr.io/token?service=ghcr.io&scope=repository:${name}:pull`, {
  headers: { Authorization: `Basic ${auth}` },
});
if (!response.ok) throw new Error(`GHCR authentication failed (HTTP ${response.status})`);
const { token } = await response.json();
if (!token) throw new Error('GHCR did not return a token');
const manifest = await fetch(`https://ghcr.io/v2/${name}/manifests/${VERSION}`, {
  headers: {
    Authorization: `Bearer ${token}`,
    Accept: [
      'application/vnd.oci.image.index.v1+json',
      'application/vnd.oci.image.manifest.v1+json',
      'application/vnd.docker.distribution.manifest.list.v2+json',
      'application/vnd.docker.distribution.manifest.v2+json',
    ].join(', '),
  },
  redirect: 'error',
});
if (manifest.status === 200) {
  if (OVERWRITE !== 'true') throw new Error('Version already exists');
} else {
  if (manifest.status !== 404) throw new Error(`GHCR returned HTTP ${manifest.status}`);
  const { errors } = await manifest.json();
  if (errors?.length !== 1 || !['MANIFEST_UNKNOWN', 'NAME_UNKNOWN'].includes(errors[0].code))
    throw new Error('Unexpected GHCR error');
}

// The attestation action reads $HOME/.docker/config.json. Keep the runner's credentials intact.
const home = mkdtempSync(join(RUNNER_TEMP, 'ghcr-'));
mkdirSync(join(home, '.docker'));
const file = join(home, '.docker', 'config.json');
writeFileSync(file, JSON.stringify({ auths: { 'ghcr.io': { auth } } }), { mode: 0o600 });
const archive = `oci-archive:${ARCHIVE}`;
const raw = execFileSync('skopeo', ['inspect', '--raw', archive]);
const children = (text) => {
  const list = JSON.parse(text).manifests;
  return list ? list.map((manifest) => manifest.digest) : [`sha256:${createHash('sha256').update(text).digest('hex')}`];
};
let source = archive;
let digest = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
// A Docker top-level type, and a BuildKit OCI index with no mediaType at all, must become an OCI index for some
// children (for example zstd layers), or skopeo guesses a Docker list and cannot convert it under
// --preserve-digests. Convert locally and use the converted copy only when conversion keeps every child digest.
if (
  JSON.parse(raw).mediaType?.startsWith('application/vnd.docker') ||
  (!JSON.parse(raw).mediaType && JSON.parse(raw).manifests)
) {
  const converted = `oci-archive:${join(home, 'converted.tar')}`;
  execFileSync('skopeo', ['copy', '--all', archive, converted], { stdio: 'inherit' });
  const convertedRaw = execFileSync('skopeo', ['inspect', '--raw', converted]);
  if (children(convertedRaw).join() === children(raw).join()) {
    source = converted;
    digest = `sha256:${createHash('sha256').update(convertedRaw).digest('hex')}`;
  }
}
execFileSync(
  'skopeo',
  ['copy', '--all', '--preserve-digests', '--authfile', file, source, `docker://${image}@${digest}`],
  { stdio: 'inherit' },
);
appendFileSync(GITHUB_OUTPUT, `home=${home}\nimage=${image}\ndigest=${digest}\n`);
