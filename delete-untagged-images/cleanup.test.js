import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

process.env.GITHUB_REPOSITORY_OWNER = 'Owner';
process.env.INPUT_GITHUB_TOKEN = 'fake';
process.env.INPUT_PACKAGES = 'images/demo';
process.env.INPUT_DELETE = 'false';
const { cleanup } = await import('./cleanup.js');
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
  const state = { rows, docs, deletes, logs, add };
  t.mock.method(globalThis, 'fetch', (url, { method, headers: requestHeaders }) => {
    if (url.startsWith('https://api.github.com/')) assert.equal(requestHeaders.authorization, 'Bearer fake');
    if (method === 'DELETE') {
      deletes.push(url);
      rows.splice(
        rows.findIndex((r) => url.endsWith(`/${r.id}`)),
        1,
      );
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
    assert.equal(url, 'https://api.github.com/users/owner/packages/container/images%2Fdemo');
    if (++reads === state.publish) add({}, ['new'], 0);
    return Response.json({ name: 'images/demo', package_type: 'container', version_count: state.count ?? rows.length });
  });
  return state;
}
test('entry point only reports candidates in dry run', async (t) => {
  const { add, logs, deletes, rows } = registry(t);
  add();
  add({}, [], 93);
  add({}, [], 1);
  add();
  rows[3].updated_at = rows[2].updated_at;
  await import('./index.js');
  assert.match(logs[0], /would delete/);
  assert.match(logs[1], /within age limit/);
  assert.match(logs[2], /within age limit/);
  assert.match(logs[3], /within age limit/);
  assert.deepEqual(deletes, []);
});
test('protect nested platforms, SBOM, provenance, subjects and digest tags across pages', async (t) => {
  const { add, logs, deletes } = registry(t);
  const platform = add();
  const sbom = add();
  const provenance = add();
  const child = add({ ...index, manifests: [platform, sbom, provenance] });
  const attested = add();
  add({ subject: attested });
  const signed = add();
  add({}, [`sha256-${signed.digest.slice(7)}.sig`]);
  const fallback = add();
  add({}, [`sha256-${fallback.digest.slice(7)}`]);
  add();
  add();
  for (let i = 13; i <= 100; i++) add({}, [`v${i}`]);
  const root = add({ ...index, manifests: [child] }, ['latest']);
  add({ subject: root });
  await cleanup('images/demo', 'true');
  assert.equal(logs.length, 104);
  assert.match(logs[0], /child of/);
  assert.match(logs[6], /digest tag/);
  assert.match(logs[100], /subject of/);
  assert.match(logs[101], /refers to/);
  assert.deepEqual(
    deletes,
    [11, 12].map((id) => `https://api.github.com/users/owner/packages/container/images%2Fdemo/versions/${id}`),
  );
});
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
  emptyIndex: (s) => s.add({ ...index, manifests: [] }),
  ghost: (s) => s.add({ ...index, manifests: [image.config] }),
  publishedDuringScan: (s) => (s.publish = 2),
  publishedBeforeDelete: (s) => (s.publish = 3),
})) {
  test(`stop before deletion: ${name}`, async (t) => {
    const state = registry(t);
    state.add();
    setup(state);
    await assert.rejects(cleanup('images/demo', 'true'));
    assert.deepEqual(state.deletes, []);
  });
}
test('validate every package and input before deleting', async (t) => {
  const { add, deletes } = registry(t);
  add();
  await assert.rejects(cleanup('images/demo,bad', 'true'), /403/);
  await assert.rejects(cleanup('images/demo', 'yes'), /Invalid delete/);
  await assert.rejects(cleanup('demo,demo', 'true'), /Duplicate/);
  await assert.rejects(cleanup('../bad', 'true'));
  assert.deepEqual(deletes, []);
});
test('stop on unexpected delete response', async (t) => {
  const state = registry(t);
  state.add();
  state.add();
  state.status = 202;
  await assert.rejects(cleanup('images/demo', 'true'), /202/);
  assert.equal(state.deletes.length, 1);
});

test('keep orphaned signatures and subjects without blocking other versions', async (t) => {
  const { add, deletes } = registry(t);
  add({}, [`sha256-${'b'.repeat(64)}.sig`]);
  add({ subject: image.config });
  add();
  await cleanup('images/demo', 'true');
  assert.deepEqual(deletes, ['https://api.github.com/users/owner/packages/container/images%2Fdemo/versions/3']);
});
test('limit the plan to 50 deletions', async (t) => {
  const { add, deletes, logs } = registry(t);
  for (let i = 0; i < 51; i++) add();
  await cleanup('images/demo', 'true');
  assert.equal(deletes.length, 50);
  assert.match(logs[50], /keep: 50 deletions/);
});

test('use the registry content type when the index omits mediaType', async (t) => {
  const state = registry(t);
  state.headers = { 'Content-Type': `${index.mediaType}; charset=utf-8` };
  const child = state.add();
  state.add({ mediaType: undefined, manifests: [child] }, ['latest']);
  await cleanup('images/demo', 'true');
  assert.deepEqual(state.deletes, []);
  assert.match(state.logs[0], /child of/);
});
