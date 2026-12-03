import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { TAG } from '../decoder/tag-types.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { installMovieRuntime } from '../runtime/movie-runtime.js';
import { buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

async function mountWithHash(hash) {
  const callbacks = new Map();
  const visits = [];
  const replacements = [];
  const location = { hash };
  const frames = buildFramesFromTags([
    { type: 'ShowFrame' },
    { type: 'FrameLabel', name: 'plain' },
    { type: 'ShowFrame' },
    { type: 'FrameLabel', name: 'first anchor', namedAnchor: true },
    { type: 'FrameLabel', name: 'alias', namedAnchor: true },
    { type: 'ShowFrame' },
    { type: 'FrameLabel', name: 'Second', namedAnchor: true },
    { type: 'ShowFrame' },
  ]);
  const context = {
    document: { readyState: 'complete', getElementById: () => null },
    location,
    history: {
      replaceState(_state, _title, fragment) {
        replacements.push(fragment);
        location.hash = fragment;
      },
    },
    addEventListener: (name, callback) => callbacks.set(name, callback),
    requestAnimationFrame: () => 1,
    visits,
    movie: {
      stageWidth: 320, stageHeight: 240, frameRate: 24, background: '#000',
      swfVersion: 6, swfBytesTotal: 1, assets: [], symbolClasses: [], exportAssets: [],
      embeddedMovies: [], linkedBinaryData: [], binaryPayloads: [],
      timelineData: {
        frames, characters: {}, frameCount: frames.length,
        scenes: [{ name: 'Intro', offset: 0, numFrames: 2 }, { name: 'Game', offset: 2, numFrames: 2 }],
      },
    },
  };
  const host = runInNewContext(`
    var window = globalThis;
    ${SWFLIB_SOURCE}
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
    (${installMovieRuntime.toString()})(__swoof_swflib, globalThis);
    __swoof_swflib.mountMovie(movie, function (connect) {
      const bridge = {};
      const { FRAME_SCRIPTS, root } = connect(bridge, []);
      bridge.root = root;
      for (let i = 0; i < movie.timelineData.frames.length; i++) {
        FRAME_SCRIPTS[i] = [function () { visits.push([i + 1, location.hash]); }];
      }
    });
  `, context);
  await new Promise(resolve => setImmediate(resolve));
  return {
    host, visits, replacements, location,
    changeHash(fragment) {
      location.hash = fragment;
      callbacks.get('hashchange')?.();
    },
  };
}

describe('root FrameLabel named anchors', () => {
  it('decodes the flag only from SWF 6 onward', () => {
    const label = flag => ({ code: TAG.FrameLabel, data: Uint8Array.from([65, 0, ...flag]) });
    const swf5 = { header: { version: 5 } };
    const swf6 = { header: { version: 6 } };
    const plain = { type: 'FrameLabel', name: 'A' };

    expect(decodeTag(label([1]), swf5)).toEqual(plain);
    expect(decodeTag(label([]), swf6)).toEqual(plain);
    expect(decodeTag(label([0]), swf6)).toEqual(plain);
    expect(decodeTag(label([1]), swf6)).toEqual({ ...plain, namedAnchor: true });

    const utf8 = new TextEncoder().encode('Café');
    const named = { code: TAG.FrameLabel, data: Uint8Array.from([...utf8, 0, 1]) };
    expect(decodeTag(named, swf5)).toEqual({ type: 'FrameLabel', name: 'CafÃ©' });
    expect(decodeTag(named, swf6)).toEqual({ type: 'FrameLabel', name: 'Café', namedAnchor: true });
  });

  it('retains the original Mario Kart Flash root anchors on frames 6 and 14', async () => {
    const { doc } = await parse(readFileSync('archive/flasharchive/Mario Kart Flash.swf'));
    const tags = doc.tags.filter(tag => tag.code === TAG.FrameLabel || tag.code === TAG.ShowFrame);
    const frames = buildFramesFromTags(tags.map(tag => decodeTag(tag, doc)));

    expect(frames.filter(frame => frame.namedAnchors).map(frame => [frame.frameIndex + 1, frame.namedAnchors])).toEqual([
      [6, ['LOGIN']],
      [14, ['SUBMITTIMES']],
    ]);
  });

  it('enters a matching encoded URL before running any frame scripts', async () => {
    const { host, visits, replacements } = await mountWithHash('#first%20anchor');

    expect(host.timeline.frame).toBe(2);
    expect(host.root.currentScene.name).toBe('Game');
    expect(visits).toEqual([[3, '#first%20anchor']]);
    expect(replacements).toEqual([]);
  });

  it.each(['', '#plain', '#second', '#%'])('starts on frame one for unmatched fragment %j', async hash => {
    const { host, visits, replacements } = await mountWithHash(hash);

    expect(host.timeline.frame).toBe(0);
    expect(visits).toEqual([[1, hash]]);
    expect(replacements).toEqual([]);
  });

  it('publishes playback and seeks to named root frames and accepts later URL changes', async () => {
    const { host, visits, replacements, location, changeHash } = await mountWithHash('#unrelated');

    host.timeline.tick();
    expect(location.hash).toBe('#unrelated');
    host.timeline.tick();
    expect(location.hash).toBe('#first%20anchor');
    host.timeline.gotoAndStop(4);
    expect(location.hash).toBe('#Second');
    expect(host.timeline.playing).toBe(false);
    changeHash('#plain');
    expect(host.timeline.frame).toBe(3);
    changeHash('#alias');
    expect(host.timeline.frame).toBe(2);
    expect(host.timeline.playing).toBe(true);

    expect(visits).toEqual([[1, '#unrelated'], [2, '#unrelated'], [3, '#first%20anchor'], [4, '#Second'], [3, '#alias']]);
    expect(replacements).toEqual(['#first%20anchor', '#Second']);
  });
});
