import test from 'node:test';
import assert from 'node:assert/strict';
import { authoringMetadata, readAuthoringMetadata } from './server/swf-authoring.js';
import { convertSwf } from './server/swf-import.js';
import { exportProjectSwf } from './server/swf-export.js';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { TAG } from '../swf2js/decoder/tag-types.js';
import { encodeTag, writeSwf } from '../swf2js/encoder/swf-writer.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';

function project(version, loop) {
  const art = { type: 'rectangle', width: 40, height: 30, x: 50, y: 60, fill: '#ff0000', strokeWidth: 0 };
  const instance = (id, symbolId, props = {}) => ({ id, name: id, type: 'symbol', symbolId, width: 200, height: 160, ...props });
  const click = { trigger: 'click', type: 'stop' };
  const scripts = [
    { id: 'init', code: 'function BadgeClass(){ this.fromClass = 81; } BadgeClass.prototype = new MovieClip(); Object.registerClass("Badge", BadgeClass);' },
    { id: 'attach', code: 'var spawned = this.attachMovie("Badge", "spawned", 200); trace("ATTACHED "+spawned.fromClass);' },
    { id: 'over', code: 'trace("over");' },
  ].map(script => ({ ...script, swfVersion: version, language: 'actionscript' }));
  return { stage: { width: 300, height: 200, frameRate: 12 }, scripts,
    symbols: [{ id: 'badge', name: 'Badge', width: 200, height: 160, durationFrames: 3, loop, linkage: 'Badge', initScript: 'init',
      elements: [{ ...art, id: 'badge-art' }] },
    { id: 'btn', name: 'Clicker', width: 200, height: 160, button: true, durationFrames: 4,
      elements: [{ ...art, id: 'button-art' }], scriptEvents: [{ on: ['rollOver'], script: 'over' }] }],
    scenes: [{ id: 'scene', durationFrames: 2,
      events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'attach' }] }],
      elements: [{ ...art, id: 'paint', name: 'Paint', buttonAction: click }, instance('standard', 'badge'),
        instance('override', 'badge', { symbolMode: loop ? 'once' : 'loop' }), instance('button', 'btn', { buttonAction: click })] }] };
}

async function inspect(bytes) {
  const { doc } = await parse(bytes);
  const { tags } = decode(doc, new DiagnosticsCollector());
  const linkedId = tags.find(tag => tag.type === 'ExportAssets').assets.find(asset => asset.name === 'Badge').id;
  const init = tags.find(tag => tag.type === 'DoInitAction' && tag.spriteId === linkedId);
  const attach = tags.find(tag => tag.type === 'DoAction' && tag.bytecode.length > 10);
  assert.ok(init && attach);
  const positions = Object.fromEntries(tags.filter(tag => tag.type.startsWith('PlaceObject') && tag.name).map(tag => [tag.name, tag.characterId]));
  assert.equal(positions.standard, linkedId);
  assert.notEqual(positions.override, linkedId);
  return { doc, init: Buffer.from(init.bytecode), attach: Buffer.from(attach.bytecode) };
}

for (const loop of [false, true]) {
  test(`reimports generated artwork, button and ${loop ? 'once' : 'loop'} clips, preserving AVM1 linkage and handlers`, async () => {
    const first = await exportProjectSwf(project(8, loop));
    const original = await inspect(first.bytes);
    assert.equal(readAuthoringMetadata(original.doc.tags).length, 3);
    assert.ok(original.doc.tags[1].length < 400);
    let bytes = first.bytes;
    for (let pass = 0; pass < 2; pass++) {
      const { project: stored } = await convertSwf(bytes, { name: 'Authored' });
      assert.equal(stored.symbols.length, 2);
      const elements = Object.fromEntries(stored.scenes[0].elements.map(e => [e.name, e]));
      const badge = stored.symbols.find(symbol => symbol.linkage === 'Badge');
      assert.equal(badge.loop, loop);
      assert.ok(badge.initScript);
      assert.equal(elements.standard.symbolId, badge.id);
      assert.equal(elements.override.symbolId, badge.id);
      assert.equal(elements.override.symbolMode, loop ? 'once' : 'loop');
      assert.equal(elements.Paint.type, 'path');
      assert.equal(elements.Paint.buttonAction.type, 'stop');
      assert.equal(elements.button.buttonAction.type, 'stop');
      assert.deepEqual(stored.symbols.find(s => s.button).scriptEvents.map(e => e.on), [['rollOver']]);
      ({ bytes } = await exportProjectSwf(stored));
      const next = await inspect(bytes);
      assert.deepEqual(next.init, original.init);
      assert.deepEqual(next.attach, original.attach);
    }
  });
}

test('malformed and stale XMP leave the native definitions available', async () => {
  const { bytes } = await exportProjectSwf(project(8, false));
  const { doc } = await parse(bytes);
  for (const damaged of [TAG.Metadata, TAG.SetBackgroundColor]) {
    const tags = doc.tags.map(tag => {
      const data = tag.data.slice();
      if (tag.code === damaged) data[0] ^= 1;
      return encodeTag(tag.code, data);
    });
    const edited = writeSwf({ ...doc.header, tags });
    assert.deepEqual(readAuthoringMetadata((await parse(edited)).doc.tags), []);
    const { project: stored } = await convertSwf(edited, { name: 'Edited' });
    assert.equal(stored.scenes[0].elements.find(e => e.name === 'Paint').type, 'symbol');
    const badge = stored.symbols.find(s => s.linkage === 'Badge');
    assert.notEqual(stored.scenes[0].elements.find(e => e.name === 'override').symbolId, badge.id);
    assert.ok(badge.initScript);
  }
});

test('legacy targets retain the SWF 6 publishing floor and ordinary native definitions', async () => {
  for (const version of [5, 6, 7]) {
    const { bytes } = await exportProjectSwf(project(version, false));
    const { doc } = await inspect(bytes);
    assert.equal(doc.header.version, Math.max(6, version));
    assert.ok(!doc.tags.some(tag => tag.code === TAG.Metadata || tag.code === TAG.FileAttributes));
  }
});

test('forged but correctly checksummed hints cannot replace a linked clip or unrelated artwork', async () => {
  const { bytes } = await exportProjectSwf(project(8, false));
  const original = await inspect(bytes);
  const rows = readAuthoringMetadata(original.doc.tags);
  const [sprite] = rows.filter(row => row[0] === 's');
  const [button] = rows.filter(row => row[0] === 'b');
  const [wrapper] = rows.filter(row => row[0] === 'w');
  // Claim the linked base is disposable and the button draws a different character.
  const forged = [['s', sprite[2], sprite[1], 1, 0], ['w', wrapper[1], button[2]]];
  const tags = original.doc.tags.filter(tag => tag.code !== TAG.Metadata).map(tag => encodeTag(tag.code, tag.data));
  const metadata = authoringMetadata(forged)(tags);
  tags.splice(1, 0, encodeTag(TAG.Metadata, Buffer.from(metadata + '\0')));
  const edited = writeSwf({ ...original.doc.header, tags });
  const { project: stored } = await convertSwf(edited, { name: 'Forged' });
  const elements = Object.fromEntries(stored.scenes[0].elements.map(e => [e.name, e]));
  assert.equal(elements.Paint.type, 'symbol');
  assert.notEqual(elements.standard.symbolId, elements.override.symbolId);
  assert.equal(stored.symbols.find(s => s.linkage === 'Badge').id, elements.standard.symbolId);
});

test('an actual SWF 5 movie keeps its attachMovie call and library linkage on republish', async () => {
  const source = project(5, false);
  delete source.symbols[0].initScript;
  source.scripts = source.scripts.filter(s => s.id !== 'init');
  source.scripts.find(s => s.id === 'attach').code = 'var spawned = this.attachMovie("Badge","spawned",200); trace(spawned._name);';
  const { doc } = await parse((await exportProjectSwf(source)).bytes);
  const swf5 = writeSwf({ ...doc.header, version: 5, tags: doc.tags.map(tag => encodeTag(tag.code, tag.data)) });
  async function attachment(bytes) {
    const { doc } = await parse(bytes);
    const { tags } = decode(doc, new DiagnosticsCollector());
    assert.ok(tags.some(tag => tag.type === 'ExportAssets' && tag.assets.some(a => a.name === 'Badge')));
    return Buffer.from(tags.find(tag => tag.type === 'DoAction' && tag.bytecode.length > 10).bytecode);
  }
  assert.equal((await parse(swf5)).doc.header.version, 5);
  const { project: stored } = await convertSwf(swf5, { name: 'Legacy' });
  const republished = await exportProjectSwf(stored);
  assert.equal(republished.version, 6);
  assert.deepEqual(await attachment(republished.bytes), await attachment(swf5));
});
