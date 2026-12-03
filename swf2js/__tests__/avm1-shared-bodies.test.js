import { describe, expect, it } from 'vitest';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

// Push "name", Push "<value>", SetVariable, End
function setVariable(name, value) {
  const strings = [name, value].map(text => [0x00, ...Buffer.from(text), 0x00]);
  const push = strings.flatMap(body => [0x96, body.length & 0xff, body.length >> 8, ...body]);
  return Uint8Array.from([...push, 0x1d, 0x00]);
}

function transpile(tags) {
  return transpileActionScript(tags, new DiagnosticsCollector(), { sharedAvm1Runtime: true, swfVersion: 8 });
}

const large = setVariable('message', 'x'.repeat(400));

describe('shared AVM1 bodies', () => {
  it('emits a repeated frame script body once and keeps one function per registration', () => {
    const result = transpile([
      { type: 'DoAction', bytecode: large }, { type: 'ShowFrame' },
      { type: 'DoAction', bytecode: large }, { type: 'ShowFrame' },
      { type: 'DoAction', bytecode: setVariable('other', 'y'.repeat(400)) }, { type: 'ShowFrame' },
    ]);
    expect(result.fullJs.match(/var _avm1Body\d+ = function/g)).toHaveLength(1);
    expect(result.fullJs.match(/_avm1Body0\.apply\(this, arguments\)/g)).toHaveLength(2);
    expect(result.fullJs.match(/x{400}/g)).toHaveLength(1);
    // A body used once stays inline, as before.
    expect(result.fullJs).toMatch(/_avm1FrameScript\(null, 2, function \(\) \{[^]*y{400}/);
    expect(result.fullJs).not.toContain('\u0000');
  });

  it('shares clip event bodies across placements', () => {
    const place = depth => ({
      type: 'PlaceObject2', depth, characterId: 5, name: `clip${depth}`,
      clipActions: [{ eventFlags: 1, bytecode: large }],
    });
    const result = transpile([place(1), place(2), place(3), { type: 'ShowFrame' }]);
    expect(result.fullJs.match(/var _avm1Body\d+ = function/g)).toHaveLength(1);
    const registrations = result.fullJs.match(/_avm1ClipAction\([^\n]*_avm1Body0, \d+\);/g);
    expect(registrations).toHaveLength(3);
    expect(result.fullJs.indexOf('var _avm1Body0')).toBeLessThan(result.fullJs.indexOf('_avm1ClipAction('));
  });

  it('runs every registration of a shared body', () => {
    const result = transpile([
      { type: 'DoAction', bytecode: large }, { type: 'ShowFrame' },
      { type: 'DoAction', bytecode: large }, { type: 'ShowFrame' },
    ]);
    const registered = [];
    const _avm1FrameScript = (sprite, frame, fn) => registered.push(fn);
    const body = result.jsFragments.join('\n');
    new Function('_avm1FrameScript', '_avm1SetVariable', 'calls', `${body}`)(_avm1FrameScript, () => {}, []);
    expect(registered).toHaveLength(2);
    expect(registered[0]).not.toBe(registered[1]);
  });
});
