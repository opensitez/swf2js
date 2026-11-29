import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { emit } from '../emitter/bundle-emitter.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function timerAbc() {
  const bytes = [16, 0, 46, 0];
  const u = (...values) => bytes.push(...values);
  const str = (value) => { const chars = [...Buffer.from(value)]; u(chars.length, ...chars); };
  u(0, 0, 0);
  const names = ['flash.utils', '', 'Timer', 'start', 'recordTimer', 'setTimeout', 'setInterval', 'timerCallback'];
  u(names.length + 1); names.forEach(str);
  u(3, 0x16, 1, 0x16, 2, 0);
  const qualified = [[1, 3], [2, 4], [2, 5], [1, 6], [1, 7], [2, 8]];
  u(qualified.length + 1);
  for (const [namespace, name] of qualified) u(7, namespace, name);
  u(1, 0, 0, 0, 0); // one parameterless script initializer
  u(0, 0, 1, 0, 0); // no metadata/classes, one script, no traits
  const code = [
    0x60, 1, 0x24, 10, 0x24, 0, 0x42, 2, 0xd5, // new Timer(10, 0) → local 1
    0xd1, 0x4f, 2, 0,                             // timer.start()
    0x5d, 3, 0xd1, 0x4f, 3, 1,                   // recordTimer(timer)
    0x5d, 4, 0x60, 6, 0x24, 30, 0x24, 1, 0x4f, 4, 3, // setTimeout(timerCallback, 30, 1)
    0x5d, 5, 0x60, 6, 0x24, 20, 0x24, 2, 0x4f, 5, 3, // setInterval(timerCallback, 20, 2)
    0x47,
  ];
  u(1, 0, 5, 2, 0, 1, code.length, ...code, 0, 0);
  return Uint8Array.from(bytes);
}

describe('Loader.unloadAndStop timer ownership', () => {
  it('cancels a compiled child and nested movie while an ordinary unload and sibling remain live', async () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-child-timers-'));
    try {
      const diagnostics = new DiagnosticsCollector();
      const header = { version: 10, frameSize: { xMin: 0, xMax: 200, yMin: 0, yMax: 200 }, frameRate: 24, frameCount: 1 };
      const bytes = Uint8Array.of(70, 87, 83, 10, 8, 0, 0, 0);
      const show = { type: 'ShowFrame' };
      const tags = [{ type: 'DoABC', abcData: timerAbc() }, show];
      const actionScript = transpileActionScript(tags, diagnostics, { sharedAvm2Runtime: true });
      expect(actionScript.avm2Blocks).toHaveLength(1);
      expect(diagnostics.hasErrors()).toBe(false);
      const bundle = emit({
        header, tags: [show], symbolTable: new SymbolTable(), actionScript: { fullJs: '' },
        embeddedSwfs: [{ characterId: 42, bytes, header, tags, symbolTable: new SymbolTable(), actionScript, embeddedSwfs: [] }],
      }, 'timers.swf', output, diagnostics, { externalTimelineData: true });

      const tasks = new Map(), timers = [], callbacks = [];
      let nextId = 0;
      function register(repeat, callback, delay) {
        const id = ++nextId;
        tasks.set(id, { repeat, callback, delay });
        return id;
      }
      let context;
      const sandbox = {
        atob, requestAnimationFrame: () => 1,
        setInterval: (fn, delay) => register(true, fn, delay),
        setTimeout: (fn, delay) => register(false, fn, delay),
        clearInterval: id => tasks.delete(id), clearTimeout: id => tasks.delete(id),
        recordTimer: timer => timers.push(timer), timerCallback: value => callbacks.push(value),
        document: {
          readyState: 'complete', getElementById: () => null,
          createElement: tag => tag === 'script' ? { remove() {} } : { getContext: () => null },
          head: { appendChild(script) {
            sandbox.document.currentScript = script;
            runInContext(readFileSync(join(bundle.bundleDir, script.src), 'utf8'), context);
            sandbox.document.currentScript = null;
            script.onload();
          } },
        },
      };
      sandbox.window = sandbox;
      context = createContext(sandbox);
      for (const path of [bundle.swflibPath, bundle.timelineDataPath, bundle.binaryDataPath, bundle.jsPath]) {
        runInContext(readFileSync(path, 'utf8'), context);
      }
      const { builtins, packages } = sandbox.__swoof_swflib;
      const parent = new builtins.Timer(40);
      parent.start();
      const parentInterval = packages.utils.setInterval(() => callbacks.push(9), 50);
      const file = runInContext('Uint8Array.of(' + bytes.join(',') + ')', context);
      async function load(loader) {
        const prior = new Set(tasks.keys());
        await new Promise((resolve, reject) => {
          loader.contentLoaderInfo.addEventListener('complete', resolve);
          loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
          loader.loadBytes(file);
        });
        const owned = [...tasks].filter(([id, task]) => !prior.has(id) && [10, 20, 30].includes(task.delay));
        expect(owned.map(([, task]) => task.delay)).toEqual([10, 30, 20]);
        return owned;
      }
      const outer = new builtins.Loader(), nested = new builtins.Loader(), sibling = new builtins.Loader();
      const firstTasks = await load(outer);
      outer.content.addChild(nested);
      const nestedTasks = await load(nested);
      const siblingTasks = await load(sibling);
      for (const [, task] of [...firstTasks, ...nestedTasks, ...siblingTasks]) {
        if (task.repeat) task.callback();
      }
      expect(timers.map(timer => timer.currentCount)).toEqual([1, 1, 1]);
      expect(callbacks.splice(0)).toEqual([2, 2, 2]);

      outer.unloadAndStop();
      expect(timers.map(timer => timer.running)).toEqual([false, false, true]);
      const canceled = [...firstTasks, ...nestedTasks];
      expect(canceled.every(([id]) => !tasks.has(id))).toBe(true);
      for (const [, task] of canceled) task.callback();
      expect(callbacks).toEqual([]);
      expect(timers[0].currentCount).toBe(1);
      expect(parent.running).toBe(true);

      sibling.unload();
      for (const [id, task] of siblingTasks) {
        expect(tasks.has(id)).toBe(true);
        task.callback();
      }
      expect(timers[2].running).toBe(true);
      expect(timers[2].currentCount).toBe(2);
      expect(callbacks.splice(0)).toEqual([1, 2]);

      const reloadedTasks = await load(outer);
      expect(timers[3].running).toBe(true);
      expect(reloadedTasks.every(([id]) => tasks.has(id))).toBe(true);
      let timerComplete = 0;
      timers[3].repeatCount = 1;
      timers[3].addEventListener('timerComplete', () => timerComplete++);
      timers[3].addEventListener('timer', () => outer.unloadAndStop());
      reloadedTasks.find(([, task]) => task.delay === 10)[1].callback();
      expect(timerComplete).toBe(0);
      expect(timers[3].running).toBe(false);
      expect(reloadedTasks.every(([id]) => !tasks.has(id))).toBe(true);
      packages.utils.clearInterval(parentInterval);
      parent.stop();
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });
});
