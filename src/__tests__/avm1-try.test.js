import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function actionTry({ flags, catchBinding = [0], tryBody, catchBody = [], finallyBody = [] }) {
  const payload = [
    flags,
    tryBody.length & 0xff, tryBody.length >> 8,
    catchBody.length & 0xff, catchBody.length >> 8,
    finallyBody.length & 0xff, finallyBody.length >> 8,
    ...catchBinding,
  ];
  return [0x8f, payload.length & 0xff, payload.length >> 8, ...payload, ...tryBody, ...catchBody, ...finallyBody];
}

function actionPushString(value) {
  const chars = [...new TextEncoder().encode(value), 0];
  return [0x96, (chars.length + 1) & 0xff, (chars.length + 1) >> 8, 0, ...chars];
}

describe('AVM1 ActionTry', () => {
  it.each([null, undefined, { token: 1 }, new TypeError('explicit value')])(
    'preserves the identity of an explicit %s throw through nested catch and finally',
    value => {
      const reg1 = [0x96, 2, 0, 4, 1];
      const trace = text => [...actionPushString(text), 0x26];
      const inner = actionTry({
        flags: 7, catchBinding: [1],
        tryBody: [...actionPushString('thrown'), 0x1c, 0x2a],
        catchBody: [...reg1, 0x26, ...reg1, 0x2a],
        finallyBody: trace('inner finally'),
      });
      const outer = actionTry({
        flags: 3, catchBinding: [...Buffer.from('error'), 0],
        tryBody: inner,
        catchBody: [...actionPushString('error'), 0x1c, 0x26],
        finallyBody: trace('outer finally'),
      });
      const script = transpileAvm1(Uint8Array.from([...outer, ...trace('after'), 0]));
      const output = [];
      new Function('console', `"use strict";\n${AVM1_RUNTIME_STUB}\n${script}`)
        .call({ thrown: value }, { log: item => output.push(item) });
      expect(output).toHaveLength(5);
      expect(output[0]).toBe(value);
      expect(output[2]).toBe(value);
      expect([output[1], output[3], output[4]]).toEqual(['inner finally', 'outer finally', 'after']);
    },
  );

  it('runs finally when a host TypeError bypasses an AVM1 catch', () => {
    const trace = text => [...actionPushString(text), 0x26];
    const arm = actionTry({
      flags: 7, catchBinding: [1],
      tryBody: [...actionPushString('failing'), 0x1c, 0x26],
      catchBody: trace('catch'),
      finallyBody: trace('finally'),
    });
    const script = transpileAvm1(Uint8Array.from([...arm, ...trace('after'), 0]));
    const output = [], hostError = new TypeError('host getter failed');
    const run = new Function('console', `"use strict";\n${AVM1_RUNTIME_STUB}\n${script}`);
    expect(() => run.call({ get failing() { throw hostError; } }, { log: item => output.push(item) })).toThrow(hostError);
    expect(output).toEqual(['finally']);
  });
  it.each([false, true])('carries try state and isolates catch pool and target changes (%s throw)', (throws) => {
    const pool = value => {
      const text = [...Buffer.from(value), 0];
      return [0x88, text.length + 2, 0, 1, 0, ...text];
    };
    const tracePool = [0x96, 2, 0, 8, 0, 0x26];
    const target = name => [...actionPushString(name), 0x20];
    const set = (name, value) => [...actionPushString(name), ...actionPushString(value), 0x1d];
    const bytecode = Uint8Array.from([
      ...pool('before'), ...tracePool,
      ...actionTry({
        flags: 7,
        catchBinding: [1],
        tryBody: [
          ...pool('try'), ...target('/tried'), ...tracePool, 0x07, // Stop.
          ...(throws ? [...actionPushString('boom'), 0x2a] : []),
        ],
        catchBody: [
          ...tracePool, ...set('beforeCatchTarget', 'yes'), 0x07,
          ...pool('catch'), ...target('/caught'), ...set('catchMark', 'yes'), ...tracePool,
          0x06, 0x81, 2, 0, 2, 0, // Play, then GotoFrame.
        ],
        finallyBody: [...tracePool, ...set('finallyMark', 'yes'), ...pool('finally'), 0x06],
      }),
      ...tracePool, ...set('afterMark', 'yes'), 0x07, 0,
    ]);
    const script = transpileAvm1(bytecode);
    const traces = [], playback = [];
    const root = new Function('console', 'playback', `
      ${AVM1_RUNTIME_STUB}
      root.createEmptyMovieClip('tried', 1);
      root.createEmptyMovieClip('caught', 2);
      for (const [name, clip] of [['base', root], ['tried', root.tried], ['caught', root.caught]]) {
        clip.stop = () => playback.push([name, 'stop']);
        clip.play = () => playback.push([name, 'play']);
        clip.gotoAndStop = (frame) => playback.push([name, 'goto', frame]);
      }
      (function () { ${script} }).call(root);
      return root;
    `)({ log: value => traces.push(value) }, playback);
    expect(traces).toEqual(throws ? ['before', 'try', 'try', 'catch', 'try', 'finally'] : ['before', 'try', 'try', 'finally']);
    expect(root.caught.catchMark).toBe(throws ? 'yes' : undefined);
    expect(root.tried.beforeCatchTarget).toBe(throws ? 'yes' : undefined);
    expect(root.caught.finallyMark).toBeUndefined();
    expect(root.tried.finallyMark).toBe('yes');
    expect(root.tried.afterMark).toBe('yes');
    expect(playback).toEqual([
      ['tried', 'stop'],
      ...(throws ? [['base', 'stop'], ['caught', 'play'], ['caught', 'goto', 3]] : []),
      ['tried', 'play'], ['tried', 'stop'],
    ]);
  });
  it('runs try/catch/finally bodies and catches a thrown AVM1 value', () => {
    const tryBody = [...actionPushString('boom'), 0x2a]; // Push; Throw
    const catchBody = [...actionPushString('error'), 0x1c, 0x17, 0]; // GetVariable; Pop
    const finallyBody = [0];
    const catchName = [...new TextEncoder().encode('error'), 0];
    const bytecode = new Uint8Array([
      ...actionTry({ flags: 3, catchBinding: catchName, tryBody, catchBody, finallyBody }),
      0,
    ]);
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm1(bytecode, diagnostics);
    expect(diagnostics.all()).toHaveLength(0);
    expect(js).toContain('catch (_avm1Caught');
    expect(js).toContain('"error", _avm1Caught');
    expect(js).toContain('finally {');
    expect(() => new Function(`${AVM1_RUNTIME_STUB}\n${js}`).call({})).not.toThrow();
  });

  it('consumes the catch operand in the header even without a catch block', () => {
    const bytecode = new Uint8Array([
      ...actionTry({ flags: 2, tryBody: [0], finallyBody: [0] }),
      0,
    ]);
    const js = transpileAvm1(bytecode, new DiagnosticsCollector());
    expect(js).toContain('finally {');
    expect(() => new Function(js).call({})).not.toThrow();
  });

  it('shares locals, catch registers, operand stack and budget with the enclosing activation', () => {
    const read = name => [...actionPushString(name), 0x1c];
    const define = (name, value) => [...actionPushString(name), ...actionPushString(value), 0x3c];
    const set = (name, value) => [...actionPushString(name), ...actionPushString(value), 0x1d];
    const reg = index => [0x96, 2, 0, 4, index];
    const bytecode = Uint8Array.from([
      ...define('outer', 'before'), ...actionPushString('kept'),
      ...actionTry({
        flags: 7,
        catchBinding: [2],
        tryBody: [...define('inner', 'local'), ...set('outer', 'changed'), ...actionPushString('discard'), ...actionPushString('boom'), 0x2a],
        catchBody: [...read('inner'), 0x26, ...reg(2), 0x26, ...set('inner', 'caught')],
        finallyBody: [...read('inner'), 0x26, ...read('outer'), 0x26, ...reg(2), 0x26],
      }),
      0x26, ...read('inner'), 0x26, ...read('outer'), 0x26, ...reg(2), 0x26, 0,
    ]);
    const script = transpileAvm1(bytecode);
    const traces = [];
    new Function('console', `${AVM1_RUNTIME_STUB}\n${script}`)({ log: value => traces.push(value) });
    expect(traces).toEqual(['local', 'boom', 'caught', 'changed', 'boom', 'kept', 'caught', 'changed', 'boom']);
    expect(script.match(/function _avm1CheckBudget\(/g)).toHaveLength(1);
  });

  it('runs finally and continues the enclosing script after a jump to the end of the try body', () => {
    const skipped = [...actionPushString('skipped'), 0x26];
    const bytecode = Uint8Array.from([
      ...actionTry({
        flags: 2,
        tryBody: [0x96, 2, 0, 5, 1, 0x9d, 2, 0, skipped.length, 0, ...skipped],
        finallyBody: [...actionPushString('finally'), 0x26],
      }),
      ...actionPushString('after'), 0x26, 0,
    ]);
    const script = transpileAvm1(bytecode, new DiagnosticsCollector());
    const traces = [];
    new Function('console', script)({ log: value => traces.push(value) });
    expect(traces).toEqual(['finally', 'after']);
  });

  it('preserves the outer With scope and unwinds scopes inside an arm before finally', () => {
    const read = name => [...actionPushString(name), 0x1c];
    const trace = name => [...read(name), 0x26];
    const withObject = (name, body) => [...read(name), 0x94, 2, 0, body.length & 255, body.length >> 8, ...body];
    const arm = actionTry({
      flags: 3,
      catchBinding: [...new TextEncoder().encode('error'), 0],
      tryBody: withObject('nested', [...trace('value'), ...actionPushString('boom'), 0x2a]),
      catchBody: [...trace('value'), ...trace('error')],
      finallyBody: trace('value'),
    });
    const script = transpileAvm1(Uint8Array.from([...withObject('outer', [...arm, ...trace('value')]), ...trace('value'), 0]));
    const traces = [];
    new Function('console', `${AVM1_RUNTIME_STUB}\n${script}`).call({
      value: 'base', outer: { value: 'outer', nested: { value: 'nested' } },
    }, { log: value => traces.push(value) });
    expect(traces).toEqual(['nested', 'outer', 'boom', 'outer', 'outer', 'base']);
  });

  it('writes a caught value to a DefineFunction2 parameter register', () => {
    const body = [
      ...actionTry({ flags: 5, catchBinding: [1], tryBody: [...actionPushString('caught'), 0x2a] }),
      0x96, 2, 0, 4, 1, 0x3e,
    ];
    const header = [102, 0, 1, 0, 2, 0, 0, 1, 112, 0, body.length, 0];
    const script = transpileAvm1(Uint8Array.from([0x8e, header.length, 0, ...header, ...body, 0]));
    const clip = {};
    new Function(`${AVM1_RUNTIME_STUB}\n${script}`).call(clip);
    expect(clip.f('original')).toBe('caught');
  });

  it('runs nested and enclosing finally arms before propagating an explicit return', () => {
    const inner = actionTry({ flags: 2,
      tryBody: [...actionPushString('result'), 0x3e],
      finallyBody: [...actionPushString('inner'), 0x26],
    });
    const outer = actionTry({ flags: 2,
      tryBody: inner,
      finallyBody: [...actionPushString('outer'), 0x26],
    });
    const script = transpileAvm1(Uint8Array.from([...outer, ...actionPushString('unreachable'), 0x26, 0]));
    const traces = [];
    const result = new Function('console', script)({ log: value => traces.push(value) });
    expect(result).toBe('result');
    expect(traces).toEqual(['inner', 'outer']);
  });
});
