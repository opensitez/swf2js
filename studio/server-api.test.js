import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import { get } from 'node:http';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStudioServer, studioRoot } from './server.js';
import { detectMediaType } from './server/assets.js';
import { applyPatch, diffDocuments } from './src/json-patch.js';
import { serializeProject, parseProjectJson } from './src/project-io.js';

const example = await readFile(path.join(studioRoot, 'examples/01-space-mission.json'), 'utf8');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
  '1f15c4890000000d49444154789c6360f8cfc0f01f0005000201a0c3b6a50000000049454e44ae426082', 'hex');
const WAV = (() => {
  const data = Buffer.alloc(44 + 8);
  data.write('RIFF', 0); data.writeUInt32LE(36 + 8, 4); data.write('WAVE', 8); data.write('fmt ', 12);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(8, 40);
  return data;
})();

let dir, server, base;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'studio-api-'));
  server = createStudioServer({ projectsDir: dir, limits: { assetLimit: 4096, swfLimit: 4096, jsonLimit: 128 * 1024 } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

async function api(method, url, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = Buffer.isBuffer(body) ? body : JSON.stringify(body);
    if (!Buffer.isBuffer(body)) init.headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(base + url, init);
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, headers: response.headers,
    body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
}

const documentOf = () => JSON.parse(serializeProject(parseProjectJson(example)));
const partsOf = (document, hashes = {}, changed = () => true) => ({
  stage: document.stage,
  assets: document.assets ?? [],
  scenes: document.scenes.map(scene => changed(scene) ? { id: scene.id, data: scene } : { id: scene.id, hash: hashes.scenes[scene.id] }),
  symbols: (document.symbols ?? []).map(symbol => ({ id: symbol.id, data: symbol })),
});

describe('Studio project API', () => {
  it('creates, lists, and loads a project split into hashed parts', async () => {
    const created = await api('POST', '/api/projects', { name: 'Space Mission', project: documentOf() });
    assert.equal(created.status, 201);
    assert.equal(created.body.id, 'space-mission');
    assert.equal(created.body.revision, 1);
    const files = await readdir(path.join(dir, 'space-mission', 'scenes'));
    assert.equal(files.length, 3);
    assert.ok(files.every(file => /^[0-9a-f]{64}\.json$/.test(file)));
    const list = await api('GET', '/api/projects');
    assert.deepEqual(list.body.projects.map(item => item.id), ['space-mission']);
    const loaded = await api('GET', '/api/projects/space-mission');
    assert.equal(loaded.headers.get('etag'), '"1"');
    assert.deepEqual(loaded.body.project, documentOf());
    assert.deepEqual(Object.keys(loaded.body.parts.scenes), documentOf().scenes.map(scene => scene.id));
    const again = await api('POST', '/api/projects', { name: 'Space Mission', project: documentOf() });
    assert.equal(again.body.id, 'space-mission-2');
  });

  it('negotiates JSON response encoding and honors exclusions and priorities', async () => {
    const cases = [
      ['gzip', 'gzip', zlib.gunzipSync],
      ['gzip;q=0.8, br', 'br', zlib.brotliDecompressSync],
      ['br;q=0, gzip', 'gzip', zlib.gunzipSync],
      ['br;q=0.4, identity;q=1', null, value => value],
      ['identity', null, value => value],
    ];
    if (zlib.zstdDecompressSync) cases.push(['gzip, br, zstd', 'zstd', zlib.zstdDecompressSync]);
    for (const [accept, expected, decode] of cases) {
      // Read raw HTTP bytes: fetch automatically decompresses recognized codings.
      const req = get(base + '/api/projects', { headers: { 'Accept-Encoding': accept } });
      const [res] = await once(req, 'response');
      assert.equal(res.headers['content-encoding'] ?? null, expected);
      assert.equal(res.headers.vary, 'Accept-Encoding');
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      assert.ok(JSON.parse(decode(Buffer.concat(chunks))).projects.length);
    }
    const none = await fetch(base + '/api/projects', { headers: { 'Accept-Encoding': '*;q=0' } });
    assert.equal(none.status, 406);
  });

  it('returns ordered manifest entries and privately caches their exact immutable bytes', async () => {
    const url = '/api/projects/space-mission';
    const response = await api('GET', url + '?view=manifest');
    assert.equal(response.body.project, undefined);
    const { manifest } = response.body;
    const expected = documentOf();
    assert.deepEqual(manifest.scenes.map(entry => entry.id), expected.scenes.map(scene => scene.id));
    for (const [index, { hash }] of manifest.scenes.entries()) {
      const res = await fetch(base + url + '/parts/' + hash);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
      assert.deepEqual(JSON.parse(bytes), expected.scenes[index]);
      assert.match(res.headers.get('cache-control'), /private.*immutable/);
      assert.equal(res.headers.get('vary'), 'Accept-Encoding');
      const cached = await fetch(base + url + '/parts/' + hash, { headers: { 'If-None-Match': res.headers.get('etag') } });
      assert.equal(cached.status, 304);
    }
    assert.equal((await api('GET', url + '/parts/..%2Fproject.json')).status, 404);
    assert.equal((await api('GET', url + '/parts/' + '0'.repeat(64))).status, 404);
  });

  it('accepts gzipped project and journal writes and limits their expanded size', async () => {
    const headers = { 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' };
    const pack = value => zlib.gzipSync(JSON.stringify(value));
    const doc = documentOf();
    const created = await api('POST', '/api/projects', pack({ name: 'Compressed', project: doc }), headers);
    assert.equal(created.status, 201);
    const url = '/api/projects/' + created.body.id;
    assert.equal((await api('POST', url + '/journal', pack({ base: 1, seq: 1, ops: [] }), headers)).status, 200);
    const body = partsOf(doc);
    const revisionHeaders = { ...headers, 'If-Match': '"1"' };
    assert.equal((await api('PUT', url, pack({ ...body, name: 'x'.repeat(150000) }), revisionHeaders)).status, 413);
    assert.equal((await api('POST', url + '/journal', pack({ ops: ['x'.repeat(150000)] }), headers)).status, 413);
    assert.equal((await api('PUT', url, Buffer.from('broken'), revisionHeaders)).status, 400);
    assert.equal((await api('PUT', url, pack(body), { ...revisionHeaders, 'Content-Encoding': 'other' })).status, 415);
    assert.equal((await api('PUT', url, pack(body), revisionHeaders)).status, 200);
    assert.equal((await api('GET', url + '?view=manifest')).body.journal.length, 0);
  });

  it('saves only changed parts and rejects stale revisions', async () => {
    const loaded = (await api('GET', '/api/projects/space-mission')).body;
    const document = loaded.project;
    document.scenes[1].name = 'Renamed';
    const before = await readdir(path.join(dir, 'space-mission', 'scenes'));
    const body = partsOf(document, loaded.parts, scene => scene.id === document.scenes[1].id);
    const saved = await api('PUT', '/api/projects/space-mission', body, { 'If-Match': '"1"' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.revision, 2);
    const after = await readdir(path.join(dir, 'space-mission', 'scenes'));
    assert.equal(after.length, 3);
    assert.equal(after.filter(file => !before.includes(file)).length, 1, 'one new part file');
    assert.equal((await api('GET', '/api/projects/space-mission')).body.project.scenes[1].name, 'Renamed');

    const stale = await api('PUT', '/api/projects/space-mission', body, { 'If-Match': '"1"' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.revision, 2);
    assert.equal((await api('PUT', '/api/projects/space-mission', body)).status, 428);
  });

  it('validates documents with the editor schema before committing', async () => {
    const loaded = (await api('GET', '/api/projects/space-mission')).body;
    const document = loaded.project;
    document.scenes[0].durationFrames = 0;
    const result = await api('PUT', '/api/projects/space-mission', partsOf(document), { 'If-Match': `"${loaded.revision}"` });
    assert.equal(result.status, 422);
    assert.match(result.body.error.message, /durationFrames/);
    const unknown = { ...partsOf(loaded.project), scenes: [{ id: loaded.project.scenes[0].id, hash: 'f'.repeat(64) }] };
    assert.equal((await api('PUT', '/api/projects/space-mission', unknown, { 'If-Match': `"${loaded.revision}"` })).status, 422);
    assert.equal((await api('GET', '/api/projects/space-mission')).body.revision, loaded.revision);
  });

  it('survives an interrupted save and ignores orphaned part files', async () => {
    const id = 'space-mission';
    const orphan = path.join(dir, id, 'scenes', 'a'.repeat(64) + '.json');
    await writeFile(orphan, '{"id":"partial"');
    await writeFile(path.join(dir, id, 'project.json.123.tmp'), '{');
    const loaded = await api('GET', `/api/projects/${id}`);
    assert.equal(loaded.status, 200);
    const saved = await api('PUT', `/api/projects/${id}`, partsOf(loaded.body.project), { 'If-Match': `"${loaded.body.revision}"` });
    assert.equal(saved.status, 200);
    assert.ok(!(await readdir(path.join(dir, id, 'scenes'))).includes(path.basename(orphan)));
  });

  it('appends journal entries in order and clears them on save', async () => {
    const loaded = (await api('GET', '/api/projects/space-mission')).body;
    const revision = loaded.revision;
    const next = structuredClone(loaded.project);
    next.scenes[0].name = 'Journaled';
    const ops = diffDocuments(loaded.project, next);
    assert.deepEqual(ops.map(op => op.path), ['/scenes/0']);
    assert.equal((await api('POST', '/api/projects/space-mission/journal', { base: revision, seq: 1, ops })).status, 200);
    assert.equal((await api('POST', '/api/projects/space-mission/journal', { base: revision, seq: 3, ops })).status, 409);
    assert.equal((await api('POST', '/api/projects/space-mission/journal', { base: revision - 1, seq: 2, ops })).status, 409);
    await writeFile(path.join(dir, 'space-mission', 'journal.ndjson'),
      (await readFile(path.join(dir, 'space-mission', 'journal.ndjson'), 'utf8')) + '{"base":');
    const reopened = (await api('GET', '/api/projects/space-mission')).body;
    assert.equal(reopened.journal.length, 1);
    const recovered = reopened.journal.reduce((document, entry) => applyPatch(document, entry.ops), reopened.project);
    assert.equal(recovered.scenes[0].name, 'Journaled');
    parseProjectJson(JSON.stringify(recovered));

    await api('PUT', '/api/projects/space-mission', partsOf(recovered), { 'If-Match': `"${revision}"` });
    assert.equal((await api('GET', '/api/projects/space-mission')).body.journal.length, 0);
    await api('POST', '/api/projects/space-mission/journal', { base: revision + 1, seq: 1, ops });
    assert.equal((await api('DELETE', '/api/projects/space-mission/journal')).status, 200);
    assert.equal((await api('GET', '/api/projects/space-mission')).body.journal.length, 0);
  });

  it('stores uploads by content hash after checking their bytes', async () => {
    const upload = (bytes, name) => api('POST', '/api/projects/space-mission/assets', bytes, { 'X-File-Name': encodeURIComponent(name) });
    const png = await upload(PNG, 'dot.txt');
    assert.equal(png.status, 201);
    assert.equal(png.body.type, 'image/png');
    assert.equal(png.body.kind, 'image');
    assert.equal(png.body.name, 'dot.txt');
    assert.equal((await upload(PNG, 'copy.png')).body.hash, png.body.hash);
    assert.equal((await upload(WAV, 'beep.wav')).body.type, 'audio/wav');
    assert.equal((await readdir(path.join(dir, 'space-mission', 'assets'))).length, 2);

    assert.equal((await upload(Buffer.from('MZ not media'), 'tool.exe')).status, 415);
    assert.equal((await upload(Buffer.alloc(5000, 1), 'big.png')).status, 413);
    const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg');
    assert.equal(svg.status, 415);
    assert.match(svg.body.error.message, /scripts/);
    assert.equal((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>'), 'ok.svg')).status, 201);
    assert.ok((await readdir(path.join(dir, 'space-mission', 'assets'))).every(file => !file.startsWith('.upload')));

    const media = await api('GET', `/api/projects/space-mission/assets/${png.body.hash}`);
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'image/png');
    assert.match(media.headers.get('content-security-policy'), /sandbox/);
    assert.deepEqual(media.body, PNG);
  });

  it('saves served asset entries and removes unreferenced media after the grace period', async () => {
    const loaded = (await api('GET', '/api/projects/space-mission')).body;
    const png = (await api('POST', '/api/projects/space-mission/assets', PNG, { 'X-File-Name': 'dot.png' })).body;
    const document = loaded.project;
    document.assets = [{ id: 'asset-1', ...png }];
    const saved = await api('PUT', '/api/projects/space-mission', partsOf(document), { 'If-Match': `"${loaded.revision}"` });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((await api('GET', '/api/projects/space-mission')).body.project.assets, document.assets);

    const assetsDir = path.join(dir, 'space-mission', 'assets');
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const file of await readdir(assetsDir)) await utimes(path.join(assetsDir, file), old, old);
    const reloaded = (await api('GET', '/api/projects/space-mission')).body;
    await api('PUT', '/api/projects/space-mission', partsOf(reloaded.project), { 'If-Match': `"${reloaded.revision}"` });
    assert.deepEqual(await readdir(assetsDir), [`${png.hash}.png`]);

    const embedded = structuredClone(reloaded.project);
    embedded.assets = [{ id: 'asset-2', name: 'x.png', kind: 'image', data: 'data:image/png;base64,' + PNG.toString('base64') }];
    const rejected = await api('PUT', '/api/projects/space-mission', partsOf(embedded), { 'If-Match': `"${reloaded.revision + 1}"` });
    assert.equal(rejected.status, 422);
  });

  it('rejects unsafe IDs, unknown routes, and hidden files', async () => {
    assert.equal((await api('GET', '/api/projects/..%2Fetc')).status, 404);
    assert.equal((await api('GET', '/api/projects/Space')).status, 404);
    assert.equal((await api('GET', '/api/projects/space-mission/assets/..%2Fproject.json')).status, 404);
    assert.equal((await api('PATCH', '/api/projects/space-mission')).status, 405);
    assert.equal((await api('GET', '/api/nope')).status, 404);
    assert.equal((await api('GET', '/server/projects.js')).status, 404);
    assert.equal((await api('GET', '/server.js')).status, 404);
    assert.equal((await api('POST', '/api/projects', { name: '' })).status, 400);
    assert.equal((await api('DELETE', '/api/projects/space-mission-2')).status, 200);
    assert.equal((await api('GET', '/api/projects/space-mission-2')).status, 404);
    assert.throws(() => createStudioServer({ projectsDir: path.join(studioRoot, 'examples') }), /outside the Studio folder/);
  });
});

describe('media detection', () => {
  it('identifies formats from bytes only', () => {
    assert.equal(detectMediaType(PNG), 'image/png');
    assert.equal(detectMediaType(WAV), 'audio/wav');
    assert.equal(detectMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(detectMediaType(Buffer.from('ID3\x04')), 'audio/mpeg');
    assert.equal(detectMediaType(Buffer.from('OggS')), 'audio/ogg');
    assert.equal(detectMediaType(Buffer.from('<html><svg>')), null);
    assert.equal(detectMediaType(Buffer.from('<?xml version="1.0"?>\n<svg>')), 'image/svg+xml');
  });
});
