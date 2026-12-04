import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function assign(name, value) {
  const payload = [0, ...new TextEncoder().encode(name), 0, 7, value, 0, 0, 0];
  return [OP.Push, payload.length, 0, ...payload, OP.SetVariable];
}

function jump(from, to) {
  const displacement = to - (from + 5);
  return [OP.Jump, 2, 0, displacement & 255, (displacement >> 8) & 255];
}

function actionFixture(bodyOffset = 0) {
  const prefixBody = assign('prefixRan', 1);
  const bridge = prefixBody.length;
  const entry = bridge + 10 + 6 + bodyOffset;
  const prefix = Uint8Array.of(...prefixBody, ...jump(bridge, entry + 5), ...jump(bridge + 5, 0));
  const bytecode = new Uint8Array(63); // Forces a six-byte SWF tag header.
  bytecode.set([...jump(entry, bridge + 5), ...assign('returned', 1), OP.End]);
  return { prefix, bytecode };
}

function execute(tags, spriteId) {
  const diagnostics = new DiagnosticsCollector();
  const { fullJs } = transpileActionScript(tags, diagnostics, { swfVersion: 8 });
  expect(diagnostics.errors()).toEqual([]);
  return new Function('spriteId', `
    var FRAME_SCRIPTS = [], SPRITE_FRAME_SCRIPTS = [];
    ${fullJs}
    var receiver = spriteId == null ? root : _clip(spriteId);
    var scripts = spriteId == null ? FRAME_SCRIPTS : SPRITE_FRAME_SCRIPTS[spriteId];
    scripts[0][0].call(receiver);
    return { prefixRan: receiver.prefixRan, returned: receiver.returned };
  `)(spriteId);
}

describe('AVM1 prefixed frame actions', () => {
  it('stops Carbon Auto Theft on its menu screens and initializes its ten levels', async () => {
    const movie = readFileSync('archive/Kongregate-Archiver/carbon-auto-theft.swf');
    const { doc, diagnostics } = await parse(movie);
    const { tags } = decode(doc, diagnostics);
    const rootTimeline = tags.filter(tag => ['DoAction', 'ShowFrame', 'FrameLabel'].includes(tag.type));
    const { fullJs } = transpileActionScript(rootTimeline, diagnostics, { swfVersion: doc.header.version });
    const run = new Function(`
      var FRAME_SCRIPTS = [];
      ${fullJs}
      let stops = 0;
      root.stop = () => { stops++; };
      root.score = 99;
      return frame => {
        for (const action of FRAME_SCRIPTS[frame - 1]) action.call(root);
        return { stops, score: root.score, level: root.level };
      };
    `)();
    expect(run(6).stops).toBe(1); // Sponsor intro
    expect(run(8).stops).toBe(2); // Main menu
    expect(run(11)).toMatchObject({ stops: 3, score: 0 }); // Mode selection
    for (let level = 1; level <= 10; level++) {
      expect(run(11 + level)).toMatchObject({ stops: 3 + level, level });
    }
    expect(diagnostics.all().filter(item => item.message?.includes('Unsupported AVM1 opcode'))).toEqual([]);
  });

  it('resolves bare names from the movie globals when a button handles a release', () => {
    const name = [...Buffer.from('Shell'), 0];
    const body = [OP.Push, 7, 0, 0, ...name, OP.GetVariable, OP.Trace, OP.End];
    const button = decodeTag({ code: TAG.DefineButton2, data: Uint8Array.of(9, 0, 0, 3, 0, 0, 0, 0, 8, 0, ...body) });
    const result = transpileActionScript([button], new DiagnosticsCollector(), { swfVersion: 6 });
    const source = result.legacyButtonScripts.get(9)[0];
    const output = [];
    new Function('console', `${AVM1_RUNTIME_STUB}
      globals.Shell = 'global';
      var release = function () { ${source} };
      release.call(root);
      root.Shell = 'local';
      release.call(root);`)({ log: value => output.push(value) });
    expect(output).toEqual(['global', 'local']);
  });

  it('enters the root and nested DoAction before following the two-way bridge', () => {
    const { prefix, bytecode } = actionFixture();
    const extension = { type: 'Unknown', code: 253, data: prefix };
    expect(execute([extension, { type: 'DoAction', bytecode }])).toEqual({ prefixRan: 1, returned: 1 });
    expect(execute([{ type: 'Sprite', characterId: 7, tags: [extension, { code: TAG.DoAction, data: bytecode }] }], 7))
      .toEqual({ prefixRan: 1, returned: 1 });
  });

  it('leaves an invalid bridge and unrelated preceding tags outside an action stream', () => {
    const { prefix, bytecode } = actionFixture();
    const action = { type: 'DoAction', bytecode };
    const result = { prefixRan: undefined, returned: undefined };
    expect(execute([{ type: 'Unknown', code: 254, data: prefix }, action])).toEqual(result);
    expect(execute([{ type: 'Unknown', code: 253, data: prefix }, { type: 'FrameLabel', name: 'test' }, action])).toEqual(result);
    const malformed = Uint8Array.from(prefix);
    malformed[malformed.length - 4] = 3; // The backwards Jump no longer has a two-byte displacement payload.
    expect(execute([{ type: 'Unknown', code: 253, data: malformed }, action])).toEqual(result);
    const invalidTarget = Uint8Array.from(prefix);
    invalidTarget.set(jump(prefix.length - 10, prefix.length + 6 + bytecode.length), prefix.length - 10);
    expect(execute([{ type: 'Unknown', code: 253, data: invalidTarget }, action])).toEqual(result);
  });

  it('uses each init, button and clip action offset within its carrier', () => {
    const init = actionFixture(2);
    const button = actionFixture(10);
    const buttonData = Uint8Array.of(9, 0, 0, 3, 0, 0, 0, 0, 0x08, 0, ...button.bytecode, 0);
    const clipHeader = [0xa2, 1, 0, 8, 0, ...Buffer.from('host\0'), 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 63, 0, 0, 0];
    const clip = actionFixture(clipHeader.length);
    const clipTag = { code: TAG.PlaceObject2, data: Uint8Array.of(...clipHeader, ...clip.bytecode, 0, 0, 0, 0) };
    const extension = data => ({ type: 'Unknown', code: 253, data });
    const diagnostics = new DiagnosticsCollector();
    const result = transpileActionScript([
      extension(init.prefix), { type: 'DoInitAction', spriteId: 8, bytecode: init.bytecode },
      extension(button.prefix), decodeTag({ code: TAG.DefineButton2, data: buttonData }),
      extension(clip.prefix), decodeTag(clipTag),
      { type: 'Sprite', characterId: 10, tags: [extension(clip.prefix), clipTag] },
    ], diagnostics, { swfVersion: 8 });

    expect(diagnostics.all()).toEqual([]);
    expect(result.avm1Scripts).toHaveLength(3);
    expect(result.legacyButtonScripts.get(9)).toHaveLength(1);
    for (const source of [...result.jsFragments, ...result.legacyButtonScripts.get(9)]) {
      expect(source).toContain('prefixRan');
      expect(source).toContain('returned');
    }
  });
});
