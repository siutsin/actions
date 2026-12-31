import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Skopeo re-serialises a manifest list when it copies it to a registry. It adds an
// `io.github.containers.compression.zstd` annotation to entries whose layers use zstd, so
// the list digest changes and a direct --preserve-digests push fails after the children
// copy. Normalise the archive locally first. Push the normalised copy only when every
// child digest stays the same, so attestations still reference the same children.
export function pushArchive(archive, dest, extraArgs, dir) {
  const children = (raw) => {
    const list = JSON.parse(raw).manifests;
    return list
      ? list.map((manifest) => manifest.digest)
      : [`sha256:${createHash('sha256').update(raw).digest('hex')}`];
  };
  const raw = execFileSync('skopeo', ['inspect', '--raw', archive]);
  const converted = `oci-archive:${join(dir, 'converted.tar')}`;
  execFileSync('skopeo', ['copy', '--all', archive, converted], { stdio: 'inherit' });
  const convertedRaw = execFileSync('skopeo', ['inspect', '--raw', converted]);
  let source = archive;
  let digest = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
  if (children(convertedRaw).join() === children(raw).join()) {
    source = converted;
    digest = `sha256:${createHash('sha256').update(convertedRaw).digest('hex')}`;
  }
  execFileSync('skopeo', ['copy', '--all', '--preserve-digests', ...extraArgs, source, `${dest}@${digest}`], {
    stdio: 'inherit',
  });
  return digest;
}
