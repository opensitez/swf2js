import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('EventDispatcher.willTrigger', () => {
  it('checks listeners on the object and along its current parent chain', () => {
    const { builtins } = makeRuntime();
    const root = new builtins.Sprite();
    const branch = new builtins.Sprite();
    const child = new builtins.Sprite();
    root.addChild(branch);
    branch.addChild(child);

    expect(child.willTrigger('change')).toBe(false);
    const listener = () => {};
    root.addEventListener('change', listener);
    expect(child.willTrigger('change')).toBe(true);

    root.removeEventListener('change', listener);
    expect(child.willTrigger('change')).toBe(false);
    child.addEventListener('change', listener);
    expect(child.willTrigger('change')).toBe(true);
  });

  it('updates the answer when an ancestor is detached or reparented', () => {
    const { builtins } = makeRuntime();
    const listeningRoot = new builtins.Sprite();
    const otherRoot = new builtins.Sprite();
    const child = new builtins.Sprite();
    listeningRoot.addChild(child);
    listeningRoot.addEventListener('complete', () => {});
    expect(child.willTrigger('complete')).toBe(true);

    listeningRoot.removeChild(child);
    expect(child.willTrigger('complete')).toBe(false);
    otherRoot.addChild(child);
    otherRoot.addEventListener('complete', () => {});
    expect(child.willTrigger('complete')).toBe(true);
  });
});
