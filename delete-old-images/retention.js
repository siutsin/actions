import assert from 'node:assert/strict';

const digestTag = /^sha256-([a-f0-9]{64})(?:\.|$)/;

// Decides what stays in one package. Returns the reason for every version, and the versions to delete in groups.
// A group is an image with its parts. A version always comes after everything that needs it, so a run that stops
// early can leave unused parts, but never an image without its parts.
export function decide(versions, manifests, options) {
  const { olderThanDays, keepTagged, keepTaggedFrom, keepTags, deleteUntagged, deleteOrphaned, missingParts } = options;
  const cutoff = Date.now() - olderThanDays * 86400000;
  const names = [...versions.keys()];
  const parts = new Map(names.map((name) => [name, new Set()]));
  const owners = new Map(names.map((name) => [name, new Set()]));
  const orphans = new Set();
  const link = (owner, part) => {
    if (!versions.has(owner)) return orphans.add(part); // A signature can outlive its image.
    parts.get(owner).add(part);
    owners.get(part).add(owner);
  };
  const imageTags = new Map();
  for (const [name, { tags }] of versions) {
    const { children, subject } = manifests.get(name);
    for (const child of children) link(name, child);
    if (subject) link(subject, name);
    for (const tag of tags) if (digestTag.test(tag)) link(`sha256:${digestTag.exec(tag)[1]}`, name);
    imageTags.set(
      name,
      tags.filter((tag) => !digestTag.test(tag)),
    );
  }

  const by = (field) => (a, b) =>
    versions.get(a)[field] - versions.get(b)[field] || versions.get(a).id - versions.get(b).id;
  // Some builds also tag each platform image. It belongs to the image of its index, so it does not count again.
  const tagged = (name) => imageTags.get(name).length > 0;
  const young = (name) => versions.get(name).updated >= cutoff;
  const guarded = (name) => imageTags.get(name).some((tag) => keepTags.some((pattern) => pattern.test(tag)));
  const ghost = (name) => missingParts === 'delete' && manifests.get(name).ghost;
  const onlyOld = keepTaggedFrom === 'old';
  const newest = names
    .filter((name) => tagged(name) && ![...owners.get(name)].some(tagged))
    .filter((name) => !onlyOld || !(young(name) || guarded(name) || ghost(name)))
    .sort(by(onlyOld ? 'updated' : 'created'))
    .reverse()
    .slice(0, keepTagged);

  const kept = new Map();
  const keep = (name, reason) => {
    if (kept.has(name)) return;
    kept.set(name, reason);
    for (const part of parts.get(name)) keep(part, `needed by ${name}`);
  };
  for (const name of names) {
    const alone = !owners.get(name).size;
    if (young(name)) keep(name, `changed within ${olderThanDays} days`);
    else if (guarded(name)) keep(name, 'protected tag');
    else if (ghost(name)) continue;
    else if (newest.includes(name))
      keep(name, keepTagged ? `one of the ${keepTagged} newest ${onlyOld ? 'old ' : ''}tagged images` : 'tagged');
    else if (!deleteOrphaned && alone && orphans.has(name)) keep(name, 'orphaned');
    else if (!deleteUntagged && alone && !tagged(name)) keep(name, 'untagged');
  }

  const old = names.filter((name) => !kept.has(name)).sort(by('updated'));
  const reasons = new Map(kept);
  const collect = (name, group) => {
    const [owner] = owners.get(name);
    reasons.set(name, owner ? `part of ${owner}` : `old and ${imageTags.get(name).length ? 'tagged' : 'untagged'}`);
    group.push(name);
    for (const part of parts.get(name)) {
      if (!reasons.has(part) && [...owners.get(part)].every((other) => reasons.has(other))) collect(part, group);
    }
    return group;
  };
  const groups = old.filter((name) => !owners.get(name).size).map((name) => collect(name, []));
  assert.equal(reasons.size, versions.size, 'Circular references.');
  return { reasons, groups };
}
