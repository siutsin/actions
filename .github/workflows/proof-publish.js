import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { pushArchive } from '../../lib/push-archive.js';
import { tagDigest } from '../../lib/tag-digest.js';

// Proof for the publish-proof job in test.yaml. It pushes a real BuildKit
// archive with the same code as publish-image, against a local registry.
const { ARCHIVE, RUNNER_TEMP } = process.env;
const archive = `oci-archive:${ARCHIVE}`;
console.log(execFileSync('skopeo', ['--version'], { encoding: 'utf8' }).trim());
const raw = execFileSync('skopeo', ['inspect', '--raw', archive]);
const originalDigest = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
const children = JSON.parse(raw).manifests.map((manifest) => manifest.digest);
const dir = mkdtempSync(join(RUNNER_TEMP, 'proof-'));
const digest = pushArchive(archive, 'docker://localhost:5000/proof/image', ['--tls-verify=false'], dir);
const response = await fetch(`http://localhost:5000/v2/proof/image/manifests/${digest}`, {
  headers: { Accept: 'application/vnd.oci.image.index.v1+json' },
});
if (!response.ok) throw new Error(`local registry returned HTTP ${response.status} for ${digest}`);
if (response.headers.get('docker-content-digest') !== digest)
  throw new Error(`local registry digest differs from ${digest}`);
const pushed = await response.json();
if (pushed.mediaType !== 'application/vnd.oci.image.index.v1+json')
  throw new Error(`pushed index mediaType is ${pushed.mediaType}`);
const pushedChildren = pushed.manifests.map((manifest) => manifest.digest);
if (pushedChildren.join() !== children.join())
  throw new Error(`child digests changed: ${pushedChildren.join()} != ${children.join()}`);
// Tripwire: this proof only tests the fix while Skopeo re-serialises the index for
// this archive. Fail loudly if the base image or Skopeo stops doing that.
if (digest === originalDigest)
  throw new Error(`pushed digest equals the original ${originalDigest}; the index was not normalised`);
for (const manifest of pushed.manifests) {
  if (!manifest.platform || manifest.platform.architecture === 'unknown') continue;
  if (manifest.annotations?.['io.github.containers.compression.zstd'] !== 'true')
    throw new Error(`platform entry ${manifest.digest} has no zstd annotation`);
}
console.log(`pushed ${digest} with ${children.length} children unchanged`);
// Tag through the same code as publish-image/tag.js, then verify each tag from the
// registry. A skopeo docker-to-docker copy re-uploads every child manifest; GHCR
// rejects that for attestation manifests (blob unknown) even though registry:2 accepts
// it, so this proof cannot reproduce the GHCR failure with the old code. It does prove
// the new path keeps the signed digest and all children.
await tagDigest('http://localhost:5000', 'proof/image', digest, ['proof-version', 'latest']);
for (const tag of ['proof-version', 'latest']) {
  const tagged = await fetch(`http://localhost:5000/v2/proof/image/manifests/${tag}`, {
    headers: { Accept: 'application/vnd.oci.image.index.v1+json' },
  });
  if (!tagged.ok) throw new Error(`local registry returned HTTP ${tagged.status} for tag ${tag}`);
  if (tagged.headers.get('docker-content-digest') !== digest)
    throw new Error(`tag ${tag} resolves to ${tagged.headers.get('docker-content-digest')}, expected ${digest}`);
  const taggedChildren = (await tagged.json()).manifests.map((manifest) => manifest.digest);
  if (taggedChildren.join() !== children.join())
    throw new Error(`tag ${tag} child digests changed: ${taggedChildren.join()} != ${children.join()}`);
}
console.log(`tagged proof-version and latest at ${digest} with ${children.length} children unchanged`);
