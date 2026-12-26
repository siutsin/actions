import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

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
      const updated = timestamp(updated_at);
      assert(updated >= timestamp(created_at), 'Update predates creation.');
      versions.set(name, { id, updated, tags });
    }
  }
  return versions;
}

async function inspect(pkg, versions, cutoff) {
  const registry = `${owner}/${pkg}`;
  const basic = Buffer.from(`${process.env.GITHUB_ACTOR}:${process.env.INPUT_GITHUB_TOKEN}`).toString('base64');
  const auth = await request(
    `https://ghcr.io/token?service=ghcr.io&scope=repository:${registry}:pull`,
    `Basic ${basic}`,
    'application/json',
  );
  const { token } = await auth.json();
  assert(typeof token === 'string' && /^\S+$/.test(token), 'Invalid registry token.');
  const reasons = new Map();
  function keep(name, reason) {
    assert(versions.has(name), 'Missing referenced version.');
    reasons.set(name, reason);
  }
  for (const [name, { updated, tags }] of versions) {
    if (updated >= cutoff) keep(name, 'within age limit');
    if (tags.length) keep(name, 'tagged');
    for (const tag of tags) {
      const match = /^sha256-([a-f0-9]{64})(?:\.|$)/.exec(tag);
      if (match) {
        const target = `sha256:${match[1]}`;
        if (versions.has(target)) keep(target, 'digest tag');
      }
    }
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
    if (indexes.includes(mediaType)) {
      assert(Array.isArray(doc.manifests) && doc.manifests.length > 0, 'Invalid index.');
      // Keep children until a later run so a failed deletion cannot break an index.
      for (const child of doc.manifests) keep(child.digest, `child of ${name}`);
    } else {
      assert(
        images.includes(mediaType) && Array.isArray(doc.layers) && doc.manifests === undefined,
        'Unexpected manifest.',
      );
      assert.match(doc.config.digest, /^sha256:[a-f0-9]{64}$/);
    }
    if (doc.subject !== undefined) {
      assert.match(doc.subject.digest, /^sha256:[a-f0-9]{64}$/);
      if (versions.has(doc.subject.digest)) keep(doc.subject.digest, `subject of ${name}`);
      keep(name, `refers to ${doc.subject.digest}`);
    }
  }
  return reasons;
}

export async function cleanup(packages, remove) {
  assert(['true', 'false'].includes(remove), 'Invalid delete input.');
  const names = packages.split(',');
  assert.equal(new Set(names).size, names.length, 'Duplicate package.');
  const plans = [];
  const cutoff = Date.now() - 93 * 86400000;
  for (const pkg of names) {
    assert.match(pkg, /^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/);
    const url = `https://api.github.com/users/${owner}/packages/container/${encodeURIComponent(pkg)}`;
    const versions = await inventory(url);
    const reasons = await inspect(pkg, versions, cutoff);
    plans.push({ pkg, url, versions, reasons });
  }
  for (const { url, versions } of plans)
    assert.deepEqual(await inventory(url), versions, 'Package changed during inspection.');
  // Bound the cost of reading every page again before each deletion.
  let remaining = 50;
  for (const { pkg, versions, reasons } of plans) {
    for (const [name, { id }] of versions) {
      if (!reasons.has(name) && remaining-- <= 0) reasons.set(name, '50 deletions per run');
      const reason = reasons.get(name);
      console.log(`${pkg} ${id} ${name} ${reason ? `keep: ${reason}` : 'would delete: old and untagged'}`);
    }
  }
  if (remove === 'true') {
    for (const { url, versions, reasons } of plans) {
      for (const [name, { id }] of versions) {
        if (reasons.has(name)) continue;
        assert.deepEqual(await inventory(url), versions, 'Package changed before deletion.');
        await request(`${url}/versions/${id}`, github, 'application/vnd.github+json', 'DELETE');
        versions.delete(name);
        console.log(`Deleted ${url}/versions/${id}`);
      }
    }
  }
}
