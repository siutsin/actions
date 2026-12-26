import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

process.env.GITHUB_REPOSITORY_OWNER = 'Owner';
process.env.INPUT_GITHUB_TOKEN = 'fake';
const defaults = {
  INPUT_PACKAGES: 'images/demo',
  INPUT_DELETE: 'false',
  INPUT_OLDER_THAN_DAYS: '90',
  INPUT_KEEP_TAGGED: '',
  INPUT_KEEP_TAGGED_FROM: 'all',
  INPUT_KEEP_TAGS: 'latest',
  INPUT_DELETE_UNTAGGED: 'true',
  INPUT_DELETE_ORPHANED: 'true',
  INPUT_MISSING_PARTS: 'stop',
  INPUT_MAX_DELETIONS: '50',
};
Object.assign(process.env, defaults);
const { cleanup } = await import('./cleanup.js');
const run = (inputs) => cleanup({ ...defaults, INPUT_DELETE: 'true', ...inputs });
const now = Date.parse('2026-05-01T00:00:00Z');
const image = {
  schemaVersion: 2,
  mediaType: 'application/vnd.oci.image.manifest.v1+json',
  config: { digest: `sha256:${'a'.repeat(64)}` },
  layers: [],
};
const index = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json' };
function registry(t) {
  t.mock.method(Date, 'now', () => now);
  const logs = [];
  t.mock.method(console, 'log', (line) => logs.push(line));
  const rows = [];
  const docs = new Map();
  const deletes = [];
  function add(doc = {}, tags = [], age = 100) {
    const id = rows.length + 1;
    const body = JSON.stringify({ ...image, annotations: { id: String(id) }, ...doc });
    const digest = `sha256:${createHash('sha256').update(body).digest('hex')}`;
    docs.set(digest, body);
    const date = new Date(now - age * 86400000).toISOString().replace('.000', '');
    rows.push({
      id,
      name: digest,
      created_at: date,
      updated_at: date,
      metadata: { container: { tags } },
    });
    return { digest };
  }
  let reads = 0;
  const deleted = () => deletes.map((url) => Number(url.split('/').at(-1)));
  const state = { rows, docs, deletes, deleted, logs, add };
  t.mock.method(globalThis, 'fetch', (url, { method, headers: requestHeaders }) => {
    if (url.startsWith('https://api.github.com/')) assert.equal(requestHeaders.authorization, 'Bearer fake');
    if (method === 'DELETE') {
      assert(url.startsWith('https://api.github.com/users/owner/packages/container/images%2Fdemo/versions/'));
      deletes.push(url);
      rows.splice(
        rows.findIndex((r) => url.endsWith(`/${r.id}`)),
        1,
      );
      // Whenever a run stops, no remaining index may lack a child that existed before.
      for (const { name } of rows)
        for (const { digest } of JSON.parse(docs.get(name)).manifests ?? [])
          assert(!docs.has(digest) || rows.some((r) => r.name === digest));
      return new Response(null, { status: state.status ?? 204 });
    }
    assert.equal(method, 'GET');
    if (url.includes('/token?')) return Response.json({ token: state.token ?? 'fake' });
    if (url.includes('/manifests/')) return new Response(docs.get(url.split('/').at(-1)), { headers: state.headers });
    if (url.includes('/versions?')) {
      const start = (Number(new URL(url).searchParams.get('page')) - 1) * 100;
      const headers = start + 100 < rows.length ? { link: '<next>; rel="next"' } : {};
      return Response.json(state.page ?? rows.slice(start, start + 100), { headers });
    }
    if (url.endsWith('/bad')) return new Response(null, { status: 403 });
    const [, name] = /^https:\/\/api\.github\.com\/users\/owner\/packages\/container\/(images%2F[\w-]+)$/.exec(url);
    if (++reads === state.publish) add({}, ['new'], 0);
    return Response.json({
      name: decodeURIComponent(name),
      package_type: 'container',
      version_count: state.count ?? rows.length,
    });
  });
  return state;
}
test('entry point only reports candidates in dry run', async (t) => {
  const { add, logs, deletes, rows } = registry(t);
  add();
  add({}, [], 1);
  add();
  rows[2].updated_at = rows[1].updated_at;
  await import('./index.js');
  assert.match(logs[0], /^images\/demo 1 sha256:\w+ \[\] would delete: old and untagged$/);
  assert.match(logs[1], /keep: changed within 90 days/);
  assert.match(logs[2], /keep: changed within 90 days/);
  assert.equal(logs[3], 'images/demo: 2 kept, 1 to delete, limit reached: no');
  assert.deepEqual(deletes, []);
});

test('protect all parts of kept images across pages', async (t) => {
  const { add, logs, deleted } = registry(t);
  const platform = add();
  const sbom = add();
  const provenance = add();
  const child = add({ ...index, manifests: [platform, sbom, provenance] });
  const root = add({ ...index, manifests: [child] }, ['v1']);
  const attestation = add({ subject: root });
  add({ ...index, manifests: [attestation] }, [`sha256-${root.digest.slice(7)}`]);
  add({}, [`sha256-${platform.digest.slice(7)}.sig`]);
  add();
  for (let i = 10; i <= 105; i++) add({}, [`v${i}`]);
  await run();
  assert.equal(logs.filter((line) => line.includes('keep: needed by')).length, 7);
  assert.deepEqual(deleted(), [9]);
});

test('delete an old image before its parts, and keep parts that another image needs', async (t) => {
  const { add, deleted, logs } = registry(t);
  const shared = add();
  const own = add();
  const old = add({ ...index, manifests: [own, shared] }, ['v1', 'v1.0'], 200);
  const attestation = add({ subject: old });
  add({ ...index, manifests: [attestation] }, [`sha256-${old.digest.slice(7)}`]);
  add({ ...index, manifests: [shared] }, ['v2']);
  await run({ INPUT_KEEP_TAGGED: '1', INPUT_DELETE_UNTAGGED: 'false' });
  assert.deepEqual(deleted(), [3, 2, 5, 4]);
  assert.match(logs[0], /keep: needed by/);
  assert.match(logs[1], /delete: part of/);
  assert.match(logs[2], /\[v1,v1.0\] delete: old and tagged/);
});

test('delete a shared part only after every image that needs it', async (t) => {
  const { add, deleted } = registry(t);
  const shared = add();
  add({ ...index, manifests: [shared] }, [], 200);
  add({ ...index, manifests: [shared] }, [], 150);
  await run();
  assert.deepEqual(deleted(), [2, 3, 1]);
});

test('a signature does not keep an old image, and an orphaned signature counts as untagged', async (t) => {
  const { add, deleted } = registry(t);
  const signed = add();
  add({}, [`sha256-${signed.digest.slice(7)}.sig`]);
  add({ subject: signed }, [], 1);
  add({}, [`sha256-${'b'.repeat(64)}.sig`]);
  add({ subject: image.config });
  await run({ INPUT_KEEP_TAGS: '*' });
  assert.deepEqual(deleted(), [1, 2, 4, 5]);
});

test('delete_untagged false keeps untagged images with their parts and orphaned signatures', async (t) => {
  const { add, deleted } = registry(t);
  add({ ...index, manifests: [add()] });
  add({}, [`sha256-${'b'.repeat(64)}.sig`]);
  add({}, ['v1']);
  add({}, ['v2'], 95);
  await run({ INPUT_DELETE_UNTAGGED: 'false', INPUT_KEEP_TAGGED: '1' });
  assert.deepEqual(deleted(), [4]);
});

for (const days of [90, 30]) {
  test(`only versions older than ${days} days qualify`, async (t) => {
    const { add, deleted } = registry(t);
    add({}, [], days);
    add({}, [], days + 1 / 86400);
    add({}, [], days - 1 / 86400);
    await run({ INPUT_OLDER_THAN_DAYS: String(days) });
    assert.deepEqual(deleted(), [2]);
  });
}

for (const [keep, expected] of [
  ['', []],
  ['1', [1, 2, 3]],
  ['2', [1, 2]],
  ['3', [1]],
  ['4', []],
  ['5', []],
]) {
  test(`keep_tagged "${keep}" counts images by creation date, not tags`, async (t) => {
    const { add, deleted, rows } = registry(t);
    add({}, ['v1'], 104);
    add({}, ['v2'], 102);
    add({}, ['v3', 'v3.0', 'v3.0.0'], 102);
    const newest = add({}, ['v4'], 101);
    add({}, [`sha256-${newest.digest.slice(7)}`], 100);
    // A moved tag changes the update date, but does not make the image newer.
    rows[0].updated_at = rows[3].updated_at;
    await run({ INPUT_KEEP_TAGGED: keep });
    assert.deepEqual(deleted().sort(), expected);
  });
}

test('tagged platform images do not count towards keep_tagged', async (t) => {
  const { add, deleted } = registry(t);
  add({}, ['v1'], 103);
  add({ ...index, manifests: [add({}, ['v2-amd64'], 102)] }, ['v2'], 102);
  add({ ...index, manifests: [add({}, ['v3-amd64']), add({}, ['v3-arm64'])] }, ['v3']);
  await run({ INPUT_KEEP_TAGGED: '2' });
  assert.deepEqual(deleted(), [1]);
});

test('young and protected images count towards keep_tagged', async (t) => {
  const { add, deleted } = registry(t);
  add({}, ['v1'], 103);
  add({}, ['v2'], 102);
  add({}, ['latest'], 101);
  add({}, ['v4'], 1);
  await run({ INPUT_KEEP_TAGGED: '2' });
  assert.deepEqual(deleted(), [1, 2]);
});

test('keep_tagged_from old counts only unprotected images past the age limit, by update date', async (t) => {
  const { add, deleted, logs, rows } = registry(t);
  add({}, ['v1'], 105);
  add({}, ['v2'], 104);
  add({}, ['v3'], 103);
  add({}, ['latest'], 101);
  add({}, ['v5'], 1);
  rows[0].updated_at = rows[3].updated_at;
  await run({ INPUT_KEEP_TAGGED: '2', INPUT_KEEP_TAGGED_FROM: 'old' });
  assert.deepEqual(deleted(), [2]);
  assert.match(logs[0], /keep: one of the 2 newest old tagged images/);
});

for (const from of ['all', 'old']) {
  test(`an image without parts does not use a place of keep_tagged from ${from}`, async (t) => {
    const { add, deleted } = registry(t);
    add({}, ['v1'], 300);
    add({}, ['v2'], 200);
    add({ ...index, manifests: [image.config] }, ['v3']);
    await run({ INPUT_KEEP_TAGGED: '1', INPUT_KEEP_TAGGED_FROM: from, INPUT_MISSING_PARTS: 'delete' });
    assert.deepEqual(deleted(), [1, 3]);
  });
}

test('keep_tags none protects no tag, and max_deletions none sets no limit', async (t) => {
  const { add, deleted } = registry(t);
  for (let i = 0; i < 60; i++) add();
  add({}, ['latest'], 200);
  add({}, ['v1']);
  await run({ INPUT_KEEP_TAGGED: '1', INPUT_KEEP_TAGS: 'none', INPUT_MAX_DELETIONS: 'none' });
  assert.equal(deleted().length, 61);
  assert(!deleted().includes(62));
});

test('delete_orphaned false keeps signatures without an image', async (t) => {
  const { add, deleted } = registry(t);
  add({}, [`sha256-${'b'.repeat(64)}.sig`]);
  add({ subject: image.config });
  const signed = add();
  add({ subject: signed });
  await run({ INPUT_DELETE_ORPHANED: 'false' });
  assert.deepEqual(deleted(), [3, 4]);
});

for (const [mode, expected] of [
  ['ignore', [1]],
  ['delete', [1, 2]],
]) {
  test(`missing_parts ${mode} handles images without parts`, async (t) => {
    const { add, deleted, logs } = registry(t);
    const ghost = (id) => ({ ...index, annotations: { id }, manifests: [image.config] });
    add(ghost('1'), [], 300);
    add(ghost('2'), ['v1'], 200);
    add(ghost('3'), ['latest']);
    add(ghost('4'), ['v2'], 1);
    add({ ...index, manifests: [image.config, add()] }, ['v3']);
    await run({ INPUT_MISSING_PARTS: mode });
    assert.deepEqual(deleted(), expected);
    assert.match(logs[4], /^::warning::images\/demo sha256:\w+ lacks 1 of 2 parts$/);
  });
}

test('keep_tags matches whole tags with wildcards', async (t) => {
  const { add, deleted, logs } = registry(t);
  add({}, ['stable']);
  add({}, ['v1.2', 'other']);
  add({}, ['v1x2']);
  add({}, ['unstable']);
  add({}, ['latest']);
  add({}, ['new'], 1);
  await run({ INPUT_KEEP_TAGGED: '1', INPUT_KEEP_TAGS: 'stable,v1.*' });
  assert.deepEqual(deleted(), [3, 4, 5]);
  assert.match(logs[0], /keep: protected tag/);
});

test('max_deletions does not split an image between runs', async (t) => {
  const { add, deleted, logs } = registry(t);
  add({}, [], 300);
  add({ ...index, manifests: [add({}, [], 200), add({}, [], 200)] }, [], 200);
  add({}, [], 100);
  await run({ INPUT_MAX_DELETIONS: '3' });
  assert.deepEqual(deleted(), [1]);
  assert.match(logs[4], /keep: limit of 3 deletions, old and untagged/);
  assert.equal(logs[5], 'images/demo: 4 kept, 1 to delete, limit reached: yes');
});

test('max_deletions splits an image that is larger than the limit, index first', async (t) => {
  const { add, deleted, logs } = registry(t);
  add({ ...index, manifests: [add(), add()] });
  await run({ INPUT_MAX_DELETIONS: '2' });
  assert.deepEqual(deleted(), [3, 1]);
  assert.match(logs[3], /1 kept, 2 to delete, limit reached: yes/);
});

test('max_deletions applies to all packages together', async (t) => {
  const { add, logs } = registry(t);
  add();
  add();
  await run({ INPUT_PACKAGES: 'images/demo,images/my--other__app', INPUT_DELETE: 'false', INPUT_MAX_DELETIONS: '3' });
  assert.equal(logs[2], 'images/demo: 0 kept, 2 to delete, limit reached: no');
  assert.equal(logs[5], 'images/my--other__app: 1 kept, 1 to delete, limit reached: yes');
});

for (const [total, limit] of [
  [50, 'no'],
  [51, 'yes'],
]) {
  test(`delete at most 50 of ${total} versions by default`, async (t) => {
    const { add, deletes, logs } = registry(t);
    for (let i = 0; i < total; i++) add();
    await run();
    assert.equal(deletes.length, 50);
    assert(logs.includes(`images/demo: ${total - 50} kept, 50 to delete, limit reached: ${limit}`));
  });
}

for (const [name, setup] of Object.entries({
  incomplete: (s) => (s.count = 2),
  missingCount: (s) => (s.count = '1'),
  extraPage: (s) => {
    for (let i = 0; i < 100; i++) s.add();
    s.count = 100;
  },
  malformed: (s) => (s.page = {}),
  duplicate: (s) => s.rows.push(s.rows[0]),
  duplicateDigest: (s) => s.rows.push({ ...s.rows[0], id: 2 }),
  badId: (s) => (s.rows[0].id = 0),
  invalidId: (s) => (s.rows[0].id = '1'),
  missingTags: (s) => (s.rows[0].metadata.container.tags = null),
  date: (s) => (s.rows[0].created_at = '2025-02-30T00:00:00Z'),
  backwards: (s) => (s.rows[0].updated_at = '2000-01-01T00:00:00Z'),
  badSubject: (s) => s.add({ subject: {} }),
  missingToken: (s) => (s.token = 0),
  emptyToken: (s) => (s.token = ''),
  wrongDigest: (s) => s.docs.clear(),
  schema: (s) => s.add({ schemaVersion: 1 }),
  unknown: (s) => s.add({ mediaType: 'unknown' }),
  missingLayers: (s) => s.add({ layers: null }),
  mixed: (s) => s.add({ manifests: [] }),
  missingIndex: (s) => s.add(index),
  badChild: (s) => s.add({ ...index, manifests: [{ digest: 'bad' }] }),
  emptyIndex: (s) => s.add({ ...index, manifests: [] }),
  ghost: (s) => s.add({ ...index, manifests: [image.config] }),
  publishedDuringScan: (s) => (s.publish = 2),
  publishedBeforeDelete: (s) => (s.publish = 3),
  circular: (s) => {
    const child = s.add();
    s.add({ ...index, manifests: [child] });
    s.rows[2].metadata.container.tags = [`sha256-${child.digest.slice(7)}`];
  },
})) {
  test(`stop before deletion: ${name}`, async (t) => {
    const state = registry(t);
    state.add();
    setup(state);
    await assert.rejects(run());
    assert.deepEqual(state.deletes, []);
  });
}
test('validate every package before deleting', async (t) => {
  const { add, deletes } = registry(t);
  add();
  await assert.rejects(run({ INPUT_PACKAGES: 'images/demo,bad' }), /403/);
  assert.deepEqual(deletes, []);
});

for (const [name, values] of Object.entries({
  packages: [undefined, '', '../bad', 'demo,demo', 'demo, other', 'demo,'],
  delete: ['', 'yes', 'TRUE'],
  older_than_days: ['', '0', '-1', '1.5', '90 days', '1e3', '1000000'],
  keep_tagged: ['0', '-1', 'all', ' '],
  keep_tagged_from: ['', 'new'],
  keep_tags: ['', 'latest,', 'latest, v1', 'v[1]', 'v1,v1'],
  delete_untagged: ['', 'no'],
  delete_orphaned: ['', 'no'],
  missing_parts: ['', 'keep'],
  max_deletions: ['', '0', 'all'],
})) {
  for (const value of values) {
    test(`reject ${name}=${JSON.stringify(value)} before the first request`, async (t) => {
      const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail());
      await assert.rejects(run({ [`INPUT_${name.toUpperCase()}`]: value }), new RegExp(`${name} (must|has)`));
      assert.equal(fetch.mock.callCount(), 0);
    });
  }
}

test('stop on unexpected delete response', async (t) => {
  const state = registry(t);
  state.add();
  state.add();
  state.status = 202;
  await assert.rejects(run(), /202/);
  assert.equal(state.deletes.length, 1);
});

test('use the registry content type when the index omits mediaType', async (t) => {
  const state = registry(t);
  state.headers = { 'Content-Type': `${index.mediaType}; charset=utf-8` };
  const child = state.add();
  state.add({ mediaType: undefined, manifests: [child] }, ['latest']);
  await run();
  assert.deepEqual(state.deletes, []);
  assert.match(state.logs[0], /needed by/);
});
