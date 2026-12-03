import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { parse } from '../parser/swf-parser.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buttonSound(release = 0) {
  const bytes = Buffer.from([
    7, 0,                  // ButtonId
    9, 0, 0x20,            // roll out stops sound 9
    9, 0, 0x17,            // roll over starts sound 9, no multiple, in/out/loop count
    0x3a, 0x11, 0, 0,      // in: 4410 samples
    0x74, 0x22, 0, 0,      // out: 8820 samples
    2, 0,                  // loops
    10, 0, 0,              // press starts sound 10
    release, 0, ...(release ? [0] : []),
  ]);
  return decodeTag({ code: TAG.DefineButtonSound, data: bytes });
}

describe('DefineButtonSound', () => {
  it('reads optional SOUNDINFO slots and preserves authored transitions and playback styles', () => {
    expect(buttonSound()).toMatchObject({ type: 'ButtonSound', buttonId: 7, sounds: {
      overUpToIdle: { soundId: 9, soundInfo: { syncStop: true } },
      idleToOverUp: { soundId: 9, soundInfo: { syncNoMultiple: true, inPoint: 4410, outPoint: 8820, loopCount: 2 } },
      overUpToOverDown: { soundId: 10, soundInfo: { syncStop: false } },
    } });
    expect(buttonSound().sounds).not.toHaveProperty('overDownToOverUp');
  });

  it('plays and stops each style through the movie event mixer on accepted button transitions', () => {
    const symbols = new SymbolTable();
    symbols.set(7, { type: 'Button', characterId: 7, version: 2, rawData: Uint8Array.of(7, 0, 0, 0, 0, 0) });
    const display = buildDisplayList([buttonSound(11), { type: 'ShowFrame' }], symbols);
    expect(display.characters[7].buttonSounds).toEqual(buttonSound(11).sounds);
    const calls = [];
    function source(id) {
      return { cloneNode() { return {
        id, paused: true, currentTime: 0, duration: 2,
        addEventListener() {},
        play() { this.paused = false; calls.push(this); },
        pause() { this.paused = true; },
      }; } };
    }
    const loaded = { 9: source(9), 10: source(10), 11: source(11) };
    const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
    const audio = runtime.createTimelineAudio(() => ({ loaded }));
    const engine = generateTimelineEngine(display, { frameRate: 24 });
    const transition = new Function('__swoof_swflib', 'loaded', engine + '\nreturn fireButtonTransition;')
      ({ playSound: audio.playSound }, loaded);
    const item = { characterId: 7, stateKey: 'a' };
    const duplicate = { characterId: 7, stateKey: 'b' };
    const hover = { name: 'idleToOverUp', from: 'idle', to: 'overUp' };
    expect(transition(item, hover)).toBe(true);
    expect(transition(item, hover)).toBe(false);
    expect(transition(duplicate, hover)).toBe(true);
    expect(calls.map(channel => [channel.id, channel.currentTime])).toEqual([[9, 0.1]]);
    expect(transition(item, { name: 'overUpToOverDown', from: 'overUp', to: 'overDown' })).toBe(true);
    expect(transition(item, { name: 'overDownToOverUp', from: 'overDown', to: 'overUp' })).toBe(true);
    expect(transition(item, { name: 'overUpToIdle', from: 'overUp', to: 'idle' })).toBe(true);
    expect(calls.map(channel => [channel.id, channel.paused])).toEqual([[9, true], [10, false], [11, false]]);
    audio.stopAll();
    expect(calls[1].paused).toBe(true);
  });

  it('attaches the authored Impossible Quiz sound to its button definition', async () => {
    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(readFileSync('archive/Swf/dagobah_The_Impossible_Quiz.swf'), diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const symbols = new SymbolTable();
    symbols.set(937, symbolTable.get(937));
    const display = buildDisplayList(tags.filter(tag => tag.type === 'ButtonSound'), symbols, diagnostics);
    expect(diagnostics.hasErrors()).toBe(false);
    expect(tags.filter(tag => tag.type === 'ButtonSound')).toHaveLength(70);
    expect(display.characters[937].buttonSounds.overUpToOverDown.soundId).toBe(936);
    expect(symbolTable.get(936).type).toBe('Sound');
  });
});

it('retains the hovered button state after a keyboard activation so the next pointer press plays its cue', () => {
  const symbols = new SymbolTable();
  symbols.set(7, { type: 'Button', characterId: 7, version: 2, rawData: Uint8Array.of(7, 0, 0, 0, 0, 0) });
  const display = buildDisplayList([buttonSound(11), { type: 'ShowFrame' }], symbols);
  const engine = generateTimelineEngine(display, { frameRate: 24 });
  const cues = [];
  const { timeline, transition, item } = new Function('__swoof_swflib', 'loaded', `
    ${engine}
    const item = { kind: 'button', characterId: 7, stateKey: 'focused', info: CHARACTERS[7], clip: {} };
    _overlayItems.push(item);
    return { timeline, item, transition: fireButtonTransition };
  `)({ playSound(id, loops, info) { cues.push([id, info]); } }, {});
  expect(transition(item, { name: 'idleToOverUp', from: 'idle', to: 'overUp' })).toBe(true);
  expect(timeline.activateAvm1FocusedButton(item.clip)).toBe(true);
  expect(transition(item, { name: 'overUpToOverDown', from: 'overUp', to: 'overDown' })).toBe(true);
  expect(timeline.activateAvm1FocusedButton(item.clip)).toBe(false);
  expect(transition(item, { name: 'overDownToOverUp', from: 'overDown', to: 'overUp' })).toBe(true);
  expect(cues.map(([id]) => id)).toEqual([9, 10, 11, 10, 11]);
  expect(cues[0][1]).toMatchObject({ syncNoMultiple: true, inPoint: 4410, outPoint: 8820, loopCount: 2 });
});
