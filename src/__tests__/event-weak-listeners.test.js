import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const previousWeakRef = globalThis.WeakRef;
afterEach(() => {
  if (previousWeakRef === undefined) delete globalThis.WeakRef;
  else globalThis.WeakRef = previousWeakRef;
});

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('EventDispatcher weak listeners', () => {
  it('stores weak listeners through WeakRef and prunes them when collected', () => {
    const refs = [];
    globalThis.WeakRef = class {
      constructor(value) { this.value = value; refs.push(this); }
      deref() { return this.value; }
    };
    const { builtins } = makeRuntime();
    const dispatcher = new builtins.EventDispatcher();
    let calls = 0;
    const listener = () => calls++;
    dispatcher.addEventListener('ping', listener, false, 0, true);

    const record = dispatcher._listeners.ping[0];
    expect(record.fn).toBeUndefined();
    expect(record.ref).toBe(refs[0]);
    dispatcher.dispatchEvent(new builtins.Event('ping'));
    expect(calls).toBe(1);

    refs[0].value = undefined;
    expect(dispatcher.hasEventListener('ping')).toBe(false);
    expect(dispatcher._listeners.ping).toHaveLength(0);
    dispatcher.dispatchEvent(new builtins.Event('ping'));
    expect(calls).toBe(1);
  });

  it('removes weak listeners by callback and falls back to strong storage without WeakRef', () => {
    delete globalThis.WeakRef;
    const { builtins } = makeRuntime();
    const dispatcher = new builtins.EventDispatcher();
    let calls = 0;
    const listener = () => calls++;
    dispatcher.addEventListener('ping', listener, false, 0, true);
    expect(dispatcher._listeners.ping[0].fn).toBe(listener);
    dispatcher.removeEventListener('ping', listener);
    dispatcher.dispatchEvent(new builtins.Event('ping'));
    expect(calls).toBe(0);
    expect(dispatcher.hasEventListener('ping')).toBe(false);
  });
});
