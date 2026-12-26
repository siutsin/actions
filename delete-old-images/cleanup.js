import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseInputs } from './inputs.js';
import { decide } from './retention.js';

const indexes = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
];
const images = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const github = `Bearer ${process.env.INPUT_GITHUB_TOKEN}`;
const owner = process.env.GITHUB_REPOSITORY_OWNER.toLowerCase();

async function request(url, authorization, accept = 'application/vnd.github+json', method = 'GET') {
  const response = await fetch(url, { method, headers: { authorization, accept }, redirect: 'error' });
  if (response.status !== (method === 'GET' ? 200 : 204))
    throw new Error(`${method} ${url} returned ${response.status}`);
  return response;
}

function timestamp(value) {
  const time = Date.parse(value);
  assert.equal(new Date(time).toISOString(), value.replace(/Z$/, '.000Z'), 'Invalid version date.');
  return time;
}

async function inventory(url) {
  const { version_count: count, name: pkg, package_type: type } = await (await request(url, github)).json();
  assert.equal(type, 'container');
  assert.equal(pkg, decodeURIComponent(url.split('/').at(-1)));
  assert(Number.isSafeInteger(count) && count > 0, 'Invalid package size.');
  const versions = new Map();
  const ids = new Set();
  for (let page = 1; versions.size < count; page++) {
    const response = await request(`${url}/versions?per_page=100&page=${page}`, github);
    const rows = await response.json();
    assert(Array.isArray(rows) && rows.length === Math.min(100, count - versions.size), 'Incomplete version list.');
    assert.equal(
      response.headers.get('link')?.includes('rel="next"') ?? false,
      versions.size + rows.length < count,
      'Inconsistent pagination.',
    );
    for (const { id, name, created_at, updated_at, metadata } of rows) {
      assert(Number.isSafeInteger(id) && id > 0 && !ids.has(id), 'Invalid version ID.');
      ids.add(id);
      assert.match(name, /^sha256:[a-f0-9]{64}$/);
      assert(!versions.has(name), 'Duplicate digest.');
      const { tags } = metadata.container;
      assert(Array.isArray(tags), 'Missing tags.');
      for (const tag of tags) assert.match(tag, /^[\w][\w.-]{0,127}$/);
      const created = timestamp(created_at);
      const updated = timestamp(updated_at);
      assert(updated >= created, 'Update predates creation.');
      versions.set(name, { id, created, updated, tags });
    }
  }
  return versions;
}

// Reads every manifest and returns the digests it refers to. A ghost is an index without any of its parts.
async function inspect(pkg, versions, missingParts) {
  const registry = `${owner}/${pkg}`;
  const basic = Buffer.from(`${process.env.GITHUB_ACTOR}:${process.env.INPUT_GITHUB_TOKEN}`).toString('base64');
  const auth = await request(
    `https://ghcr.io/token?service=ghcr.io&scope=repository:${registry}:pull`,
    `Basic ${basic}`,
    'application/json',
  );
  const { token } = await auth.json();
  assert(typeof token === 'string' && /^\S+$/.test(token), 'Invalid registry token.');
  const manifests = new Map();
  for (const name of versions.keys()) {
    const response = await request(
      `https://ghcr.io/v2/${registry}/manifests/${name}`,
      `Bearer ${token}`,
      [...indexes, ...images].join(', '),
    );
    const body = await response.text();
    assert.equal(`sha256:${createHash('sha256').update(body).digest('hex')}`, name, 'Wrong manifest digest.');
    const doc = JSON.parse(body);
    assert.equal(doc.schemaVersion, 2);
    const { mediaType = response.headers.get('content-type')?.split(';')[0].trim() } = doc;
    let children = [];
    let ghost = false;
    if (indexes.includes(mediaType)) {
      assert(Array.isArray(doc.manifests) && doc.manifests.length > 0, 'Invalid index.');
      const listed = doc.manifests.map(({ digest }) => digest);
      for (const child of listed) assert.match(child, /^sha256:[a-f0-9]{64}$/);
      children = listed.filter((child) => versions.has(child));
      ghost = !children.length;
      const missing = listed.length - children.length;
      assert(!missing || missingParts !== 'stop', 'Missing referenced version.');
      if (missing) console.log(`::warning::${pkg} ${name} lacks ${missing} of ${listed.length} parts`);
    } else {
      assert(
        images.includes(mediaType) && Array.isArray(doc.layers) && doc.manifests === undefined,
        'Unexpected manifest.',
      );
      assert.match(doc.config.digest, /^sha256:[a-f0-9]{64}$/);
    }
    if (doc.subject !== undefined) assert.match(doc.subject.digest, /^sha256:[a-f0-9]{64}$/);
    manifests.set(name, { children, ghost, subject: doc.subject?.digest });
  }
  return manifests;
}

export async function cleanup(env) {
  const options = parseInputs(env);
  const plans = [];
  for (const pkg of options.packages) {
    const url = `https://api.github.com/users/${owner}/packages/container/${encodeURIComponent(pkg)}`;
    const versions = await inventory(url);
    plans.push({
      pkg,
      url,
      versions,
      ...decide(versions, await inspect(pkg, versions, options.missingParts), options),
    });
  }
  for (const { url, versions } of plans)
    assert.deepEqual(await inventory(url), versions, 'Package changed during inspection.');

  // Every deletion reads the full version list again, so the limit also bounds the API use.
  let space = options.maxDeletions;
  let full = false;
  for (const plan of plans) {
    const { pkg, versions, reasons, groups } = plan;
    plan.selected = new Set();
    for (const group of groups) {
      // Do not split an image between two runs, unless it alone is larger than the limit.
      if (full || (group.length > space && space < options.maxDeletions)) full = true;
      else {
        full = group.length > space;
        for (const name of group.slice(0, space)) plan.selected.add(name);
        space -= Math.min(space, group.length);
      }
    }
    const candidates = new Set(groups.flat());
    for (const [name, { id, tags }] of versions) {
      const limited = candidates.has(name) && !plan.selected.has(name);
      const action = plan.selected.has(name) ? (options.remove ? 'delete' : 'would delete') : 'keep';
      const reason = limited ? `limit of ${options.maxDeletions} deletions, ${reasons.get(name)}` : reasons.get(name);
      console.log(`${pkg} ${id} ${name} [${tags}] ${action}: ${reason}`);
    }
    const count = plan.selected.size;
    const limit = candidates.size > count ? 'yes' : 'no';
    console.log(`${pkg}: ${versions.size - count} kept, ${count} to delete, limit reached: ${limit}`);
  }
  if (!options.remove) return;
  for (const { url, versions, selected } of plans) {
    for (const name of selected) {
      const { id } = versions.get(name);
      assert.deepEqual(await inventory(url), versions, 'Package changed before deletion.');
      await request(`${url}/versions/${id}`, github, 'application/vnd.github+json', 'DELETE');
      versions.delete(name);
      console.log(`Deleted ${url}/versions/${id}`);
    }
  }
}
