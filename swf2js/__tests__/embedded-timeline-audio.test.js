import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { TAG } from '../decoder/tag-types.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { emit } from '../emitter/bundle-emitter.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('embedded timeline audio', () => {
  it('plays local StartSound and StartSound2 events and owns its stream and channels', async () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-child-audio-'));
    const header = { version: 10, frameSize: { xMin: 0, xMax: 200, yMin: 0, yMax: 200 }, frameRate: 24, frameCount: 2 };
    const actionScript = { fullJs: '' };
    const bytes = Uint8Array.of(0x46, 0x57, 0x53, 10, 8, 0, 0, 0);
    const diagnostics = new DiagnosticsCollector();
    const soundSymbols = () => {
      const symbolTable = new SymbolTable();
      symbolTable.set(7, {
        type: 'Sound', characterId: 7, codecId: 0, sampleRate: 44100,
        sampleCount: 2, rawData: Uint8Array.of(128, 140),
      });
      return symbolTable;
    };
    const start = { type: 'StartSound', soundId: 7, soundInfo: { loopCount: 1 } };
    const link = { type: 'SymbolClass', rawData: Uint8Array.from([1, 0, 7, 0, ...Buffer.from('example.ChildSound'), 0]) };
    const stopByName = decodeTag({
      code: TAG.StartSound2, data: Uint8Array.from([...Buffer.from('example.ChildSound'), 0, 0x20]),
    });
    const streamHead = { type: 'SoundStreamHead', streamCompression: 3, streamRate: 3 };
    const streamBlock = { type: 'SoundStreamBlock', rawData: Uint8Array.of(128, 140) };
    const show = { type: 'ShowFrame' };
    const childSymbols = soundSymbols();
    childSymbols.set(8, { ...childSymbols.get(7), characterId: 8 });
    childSymbols.set(9, {
      type: 'Sprite', characterId: 9, frameCount: 1,
      tags: [
        { code: TAG.StartSound, data: Uint8Array.of(8, 0, 0) },
        { code: TAG.ShowFrame, data: new Uint8Array() },
      ],
    });
    const placeSprite = { type: 'PlaceObject2', depth: 1, characterId: 9 };
    const embedded = {
      characterId: 42, bytes, header, symbolTable: childSymbols, embeddedSwfs: [],
      actionScript: { fullJs: `
        var sound = new globalThis.flash.media.Sound('https://media.other.test/script-child.mp3');
        globalThis.testScriptAudio.push({ sound: sound, channels: [sound.play(0, 3), sound.play()],
          mixer: globalThis.flash.media.SoundMixer });
      ` },
      tags: [link, streamHead, start, streamBlock, placeSprite, show, stopByName, show],
    };
    try {
      const bundle = emit({
        header, tags: [start, show, show], symbolTable: soundSymbols(), actionScript, embeddedSwfs: [embedded],
      }, 'movie-audio.swf', output, diagnostics, { externalTimelineData: true });
      const playCalls = [];
      const media = [];
      class Audio {
        constructor() {
          this.paused = true;
          this.readyState = 2;
          this.currentTime = 0;
          this.duration = 5;
          this.buffered = { length: 1, start: () => 0, end: () => this.duration };
          this.listeners = {};
          media.push(this);
        }
        cloneNode() { const clone = new Audio(); clone.src = this.src; return clone; }
        addEventListener(type, listener) { this.listeners[type] = listener; }
        removeEventListener(type, listener) { if (this.listeners[type] === listener) delete this.listeners[type]; }
        play() { this.paused = false; playCalls.push(this); this.listeners.playing?.(); return Promise.resolve(); }
        pause() { this.paused = true; }
      }
      let context;
      const sandbox = {
        Audio, URL, atob, location: { href: 'https://swoof.test/index.html' },
        setTimeout, requestAnimationFrame: () => 1, testScriptAudio: [],
        document: {
          readyState: 'complete',
          querySelector: selector => selector === 'meta[name="swoof-external-resources"]'
            ? { content: 'allow' } : null,
          getElementById: () => null,
          createElement: tag => tag === 'script' ? { remove() {} } : { getContext: () => null },
          head: {
            appendChild(script) {
              sandbox.document.currentScript = script;
              runInContext(readFileSync(join(bundle.bundleDir, script.src), 'utf8'), context);
              sandbox.document.currentScript = null;
              script.onload();
            },
          },
        },
      };
      sandbox.window = sandbox;
      context = createContext(sandbox);
      for (const path of [bundle.swflibPath, bundle.movieDataPath, bundle.binaryDataPath, bundle.jsPath]) {
        runInContext(readFileSync(path, 'utf8'), context);
      }
      await Promise.resolve();
      const rootSound = playCalls.find(audio => audio.src === 'assets/sound_7.wav');
      expect(rootSound?.paused).toBe(false);

      async function loadChild() {
        return runInContext(`(async function () {
          const loader = globalThis.reuseLoader || new Loader();
          __swoof_swflib.stage.addChild(loader);
          await new Promise(function (resolve, reject) {
            loader.contentLoaderInfo.addEventListener('complete', resolve);
            loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
            loader.loadBytes(Uint8Array.of(${bytes.join(',')}));
          });
          return loader;
        })()`, context);
      }
      const first = await loadChild();
      const second = await loadChild();
      const [firstScript, secondScript] = sandbox.testScriptAudio;
      const [firstChannelA, firstChannelB] = firstScript.channels.map(channel => channel._audio);
      const [secondChannelA, secondChannelB] = secondScript.channels.map(channel => channel._audio);
      const lateEnded = secondChannelA.listeners.ended;
      const parentScript = runInContext("new Sound('script-parent.mp3').play()", context)._audio;
      expect([firstChannelA, firstChannelB, secondChannelA, secondChannelB, parentScript].every(audio => !audio.paused)).toBe(true);
      firstScript.channels[0].stop();
      const restartedSibling = firstScript.sound.play()._audio;
      expect(firstChannelA.paused).toBe(true);
      expect(firstChannelB.paused).toBe(false);
      const [firstSound, secondSound] = playCalls.filter(audio => audio.src === 'assets/embedded_42/sound_7.wav');
      const spriteSounds = playCalls.filter(audio => audio.src === 'assets/embedded_42/sound_8.wav');
      const streams = media.filter(audio => audio.src === 'assets/embedded_42/sound_stream.wav');
      expect(firstSound).toBeDefined();
      expect(secondSound).toBeDefined();
      expect(spriteSounds.map(audio => audio.paused)).toEqual([false, false]);
      expect(streams.map(audio => audio.paused)).toEqual([false, false]);

      sandbox.__swoof_swflib.stage.removeChild(first);
      expect(streams.map(audio => audio.paused)).toEqual([true, false]);
      sandbox.__swoof_swflib.stage.addChild(first);
      expect(streams.map(audio => audio.paused)).toEqual([false, false]);

      first.content.gotoAndStop(2);
      expect(firstSound.paused).toBe(true);
      expect(streams[0].paused).toBe(true);
      expect(playCalls.filter(audio => audio.src === 'assets/embedded_42/sound_8.wav')).toEqual(spriteSounds);
      expect(secondSound.paused).toBe(false);
      expect(rootSound.paused).toBe(false);
      second.unloadAndStop();
      expect(firstScript.mixer.areSoundsInaccessible()).toBe(true);
      expect([restartedSibling, firstChannelB, secondChannelA, secondChannelB, parentScript].map(audio => audio.paused))
        .toEqual([false, false, true, true, false]);
      lateEnded();
      expect(secondChannelA.paused).toBe(true);
      expect(secondScript.sound.play()._audio).toBeNull();
      expect(secondSound.paused).toBe(true);
      expect(spriteSounds.map(audio => audio.paused)).toEqual([false, true]);
      expect(streams[1].paused).toBe(true);
      secondSound.listeners.ended();
      expect(secondSound.paused).toBe(true);
      expect(rootSound.paused).toBe(false);
      sandbox.reuseLoader = second;
      const reload = await loadChild();
      expect(reload).toBe(second);
      const reloadedChannels = sandbox.testScriptAudio[2].channels;
      expect(reloadedChannels.every(channel => !channel._audio.paused)).toBe(true);
      let completed = 0;
      reloadedChannels[1].addEventListener('soundComplete', () => completed++);
      reloadedChannels[1]._audio.listeners.ended();
      expect(completed).toBe(1);
      expect(reloadedChannels[1]._audio).toBeNull();
      sandbox.testScriptAudio[2].mixer.stopAll();
      expect(sandbox.testScriptAudio[2].mixer.areSoundsInaccessible()).toBe(false);
      expect([rootSound, parentScript, firstChannelB, restartedSibling, spriteSounds[0]].every(audio => audio.paused)).toBe(true);
      expect(reloadedChannels[0]._audio).toBeNull();
      expect(sandbox.testScriptAudio[2].sound.play()._audio.paused).toBe(false);
      reload.unloadAndStop();
      expect(diagnostics.hasErrors()).toBe(false);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });
});
