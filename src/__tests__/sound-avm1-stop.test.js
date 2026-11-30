import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM1_RUNTIME_FACTORY_SOURCE, SWFLIB_SOURCE } from '../runtime/index.js';
import { timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

it('stops all repeated script channels matching the AVM1 target and optional attached name', () => {
  class Audio {
    paused = true;
    cloneNode() { return new Audio(); }
    addEventListener() {}
    removeEventListener() {}
    play() { this.paused = false; }
    pause() { this.paused = true; }
  }
  const result = runInNewContext(`
    ${SWFLIB_SOURCE}
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    const createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
    function boot() {
      return createAvm1Runtime({
        global: globalThis, runtime: __swoof_swflib, swfVersion: 8,
        exportAssets: [{ name: 'chime', id: 10 }, { name: 'door', id: 11 }],
        characters: {}, displayList: {}, spritePlay: {}, frames: [], frameScripts: [], spriteFrameScripts: {},
        loaded: { 10: new Audio(), 11: new Audio() },
      });
    }
    const one = boot(), two = boot();
    const left = one.root.createEmptyMovieClip('left', 1);
    const right = one.root.createEmptyMovieClip('right', 2);
    const Sound = one.globals.Sound;
    function namedSound(Type, target, linkage) {
      const sound = new Type(target);
      sound.attachSound(linkage);
      return sound;
    }
    const leftSound = namedSound(Sound, left, 'chime');
    const rightSound = namedSound(Sound, right, 'chime');
    const other = namedSound(two.globals.Sound, null, 'chime');
    const channels = [leftSound.start(), leftSound.start(), rightSound.start(), other.start()];
    leftSound.attachSound('door');
    channels.push(leftSound.start());
    function stopped() { return channels.map(channel => Boolean(channel._stopped)); }
    const owner = new Sound('left');
    owner.stop('missing');
    const missing = stopped();
    owner.stop('chime');
    const named = stopped();
    owner.stop();
    const targeted = stopped();
    new Sound().stop();
    ({ missing, named, targeted, global: stopped() });
  `, { Audio });
  expect(result).toEqual({
    missing: [false, false, false, false, false],
    named: [true, true, false, false, false],
    targeted: [true, true, false, false, true],
    global: [true, true, true, false, true],
  });
});

it('initializes Sound state when an AS2 subclass calls super() into the host class', () => {
  class Audio {
    paused = true;
    cloneNode() { return new Audio(); }
    addEventListener() {}
    removeEventListener() {}
    play() { this.paused = false; }
    pause() { this.paused = true; }
  }
  const result = runInNewContext(`
    ${SWFLIB_SOURCE}
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    const createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
    const avm1 = createAvm1Runtime({
      global: globalThis, runtime: __swoof_swflib, swfVersion: 8,
      exportAssets: [{ name: 'shot', id: 7 }],
      characters: {}, displayList: {}, spritePlay: {}, frames: [], frameScripts: [], spriteFrameScripts: {},
      loaded: { 7: new Audio() },
    });
    const HostSound = avm1.globals.Sound;
    const { _avm1Extend, _avm1Super, _avm1MarkBytecodeFunction, _callMethod } = avm1;
    const NewSound = _avm1MarkBytecodeFunction(function NewSound(target, linkage) {
      const superRef = _avm1Super(this, NewSound);
      _callMethod(superRef, '', [target]);
      this.attachSound(linkage);
    });
    _avm1Extend(NewSound, HostSound);
    // Construct the same way AVM1 bytecode does for DefineFunction classes.
    const instance = Object.create(NewSound.prototype);
    NewSound.call(instance, null, 'shot');
    const channel = instance.start(0, 1);
    ({
      hasChannels: instance._channels instanceof Set,
      played: Boolean(channel && !channel._stopped),
    });
  `, { Audio });
  expect(result.hasChannels).toBe(true);
  expect(result.played).toBe(true);
});
