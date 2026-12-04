import { it } from 'node:test';
import assert from 'node:assert/strict';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { buildSwf } from '../swf2js/encoder/swf-builder.js';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decodeButton } from '../swf2js/decoder/button-decoder.js';
import { transpileActionScript } from '../swf2js/transpiler/actionscript.js';
import { OP } from '../swf2js/transpiler/avm1/avm1-opcodes.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { standaloneLinkedActions } from './server/linked-actions.js';

const jump = (start, target) => [OP.Jump, 2, 0, (target - start - 5) & 255, (target - start - 5) >> 8 & 255];

function execute(bytes) {
  const diagnostics = new DiagnosticsCollector();
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode: bytes }], diagnostics, { swfVersion: 8 });
  assert.deepEqual(diagnostics.errors(), []);
  return new Function(`var FRAME_SCRIPTS = [];
    ${fullJs}
    FRAME_SCRIPTS[0][0].call(root); return root.count;`)();
}

for (const entry of [40000, 140000]) {
  it(`executes a button and clip handler with an entry at byte ${entry} after native export`, async () => {
    const source = new Uint8Array(entry + 6);
    // Start at the handler, follow jumps back through each 20 KB of the carrier,
    // then execute the first assignment. Entering at zero would set count to 1.
    const assign = value => [OP.Push, 12, 0, 0, 99, 111, 117, 110, 116, 0, 7, value, 0, 0, 0, OP.SetVariable];
    source.set([...assign(1), OP.End]);
    source.set([...assign(7), OP.End], 40);
    for (let at = entry; at >= 20000; at -= 20000) source.set(jump(at, at === 20000 ? 40 : at - 20000), at);
    const bytes = standaloneLinkedActions(source, entry);
    assert.equal(execute(bytes), 7);
    const place = { characterId: 9, depth: 1 };
    const button = { type: 'button', buttonStates: {}, actions: [{ conditions: { overDownToOverUp: true }, bytes }] };
    const frame = { places: [place], removes: [] };
    const { bytes: swf } = buildSwf({ version: 8, frameSize: { xMin: 0, yMin: 0, xMax: 4000, yMax: 4000 }, frameRate: 12,
      displayList: { frames: [frame], characters: { 9: button } }, compress: false,
      tags: [{ type: 'PlaceObject2', ...place, clipActions: [{ eventFlags: 1, bytecode: bytes }] }, { type: 'ShowFrame' }] });
    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(swf, diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const placed = tags.find(tag => tag.type === 'PlaceObject2');
    assert.equal(execute(placed.clipActions[0].bytecode), 7);
    const action = decodeButton(symbolTable.get(9).rawData).actions[0];
    assert.equal(execute(action.bytecode), 7);
  });
}
