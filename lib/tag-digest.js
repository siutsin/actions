import { createHash } from 'node:crypto';

// Tag a digest through the registry API. Fetch the manifest once by digest and upload the
// same bytes under each tag. This copies no blobs and uploads no child manifests, so every
// tag resolves to the exact digest that was signed. A docker-to-docker skopeo copy instead
// re-uploads every child manifest, which GHCR can reject (blob unknown) for attestation
// manifests even though their blobs are present.
// `auth` is the base64 credentials from the docker config, or undefined for an open registry.

export async function tagDigest(registry, name, digest, tags, auth) {
  const headers = {};
  if (auth) {
    const host = new URL(registry).hostname;
    const response = await fetch(`${registry}/token?service=${host}&scope=repository:${name}:pull,push`, {
      headers: { Authorization: `Basic ${auth}` },
    });
    if (!response.ok) throw new Error(`registry token request failed (HTTP ${response.status})`);
    const { token } = await response.json();
    if (!token) throw new Error('registry did not return a token');
    headers.Authorization = `Bearer ${token}`;
  }
  const accept = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ].join(', ');
  const manifest = await fetch(`${registry}/v2/${name}/manifests/${digest}`, {
    headers: { ...headers, Accept: accept },
  });
  if (!manifest.ok) throw new Error(`registry returned HTTP ${manifest.status} for ${digest}`);
  const type = manifest.headers.get('content-type');
  if (!type) throw new Error(`registry returned no content type for ${digest}`);
  const body = await manifest.arrayBuffer();
  const actual = `sha256:${createHash('sha256').update(Buffer.from(body)).digest('hex')}`;
  if (actual !== digest) throw new Error(`registry returned ${actual} for ${digest}`);
  for (const tag of tags) {
    const put = await fetch(`${registry}/v2/${name}/manifests/${tag}`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': type },
      body,
    });
    if (!put.ok) throw new Error(`tagging ${digest} as ${tag} failed (HTTP ${put.status})`);
  }
}
