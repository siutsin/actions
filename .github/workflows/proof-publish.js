import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { pushArchive } from '../../lib/push-archive.js';

// Proof for the publish-proof job in test.yaml. It pushes a real BuildKit
// archive with the same code as publish-image, against a local registry.
const { ARCHIVE, RUNNER_TEMP } = process.env;
const archive = `oci-archive:${ARCHIVE}`;
console.log(execFileSync('skopeo', ['--version'], { encoding: 'utf8' }).trim());
const children = JSON.parse(execFileSync('skopeo', ['inspect', '--raw', archive])).manifests.map(
  (manifest) => manifest.digest,
);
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
console.log(`pushed ${digest} with ${children.length} children unchanged`);
