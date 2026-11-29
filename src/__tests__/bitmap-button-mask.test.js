import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { encodeBitmap } from '../emitter/asset-encoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const shifted = { ...identity, a: 2, d: 2, tx: 40, ty: 20 };
const hit = [{ characterId: 8 }];
const characters = {
  4: { type: 'bitmap', assetId: 99 },
  8: { type: 'shape', draws: [{ path: [['M', 0, 0], ['L', 12, 0], ['L', 12, 10], ['L', 0, 10], ['Z']], fill: '#f00' }] },
  10: { type: 'sprite', frames: [{ places: [
    { depth: 1, clipDepth: 2, characterId: 4, matrix: shifted },
    { depth: 2, characterId: 8, matrix: identity },
  ] }] },
};

function timeline(loaded, runtime) {
  const engine = generateTimelineEngine({ frames: [], characters }, { stageW: 12, stageH: 10, frameCount: 1 });
  return new Function('loaded', '__swoof_swflib', engine + '\nreturn {buttonHit, drawCharacter, authoredMaskSource};')(loaded, runtime);
}

describe('authored Bitmap leaf hit geometry', () => {
  it('uses the loaded bitmap dimensions and the same transformed placement as Canvas paint', () => {
    const loaded = { 99: { width: 1, height: 1, naturalWidth: 3, naturalHeight: 2 } };
    const { buttonHit, drawCharacter } = timeline(loaded);
    const calls = [];
    const context = {
      globalAlpha: 1, save() {}, restore() {},
      setTransform(...values) { calls.push(values); },
      drawImage(...values) { calls.push(values); },
    };
    drawCharacter(context, 4, shifted, 0, '', null);
    expect(calls).toEqual([[2, 0, 0, 2, 2, 1], [loaded[99], 0, 0]]);
    const item = { matrix: shifted, info: { buttonHitStates: [{ characterId: 4 }] } };
    expect(buttonHit(item, 7.5, 4.5)).toBe(true);
    expect(buttonHit(item, 8, 4.5)).toBe(false);
    expect(buttonHit(item, 7.5, 5)).toBe(false);
    loaded[99] = null;
    expect(buttonHit(item, 2.5, 1.5)).toBe(false);
  });

  it('finds the live bitmap dimensions for direct and nested clip-depth masks', () => {
    const { buttonHit } = timeline({ 99: { width: 3, height: 2 } });
    const masks = [{ characterId: 4, matrix: shifted }];
    const direct = { matrix: identity, info: { buttonHitStates: hit }, masks };
    const nested = { matrix: identity, info: { buttonHitStates: [{ characterId: 10 }] } };
    for (const item of [direct, nested]) {
      expect(buttonHit(item, 7.5, 4.5)).toBe(true);
      expect(buttonHit(item, 8, 4.5)).toBe(false);
    }
  });

  it('uses the replacement bitmap attached to an assigned mask clip', () => {
    const { authoredMaskSource } = timeline({ 99: { width: 20, height: 20 } });
    const clip = {
      _swoofCharacterId: 4,
      _swoofLoadedImage: { width: 3, height: 2 },
      localToGlobal: ({ x, y }) => ({ x: x + 4, y: y + 2 }),
    };
    expect(authoredMaskSource.contains(clip, 6.5, 3.5)).toBe(true);
    expect(authoredMaskSource.contains(clip, 7, 3.5)).toBe(false);
  });

  it('applies mixed or empty bitmap coverage only to mask gating', () => {
    const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;');
    const img = { width: 3, height: 2, _swoofMaskCoverage: 'IQ==' }; // top-left and bottom-right
    const { buttonHit, authoredMaskSource } = timeline({ 99: img }, runtime);
    const direct = { matrix: identity, info: { buttonHitStates: hit }, masks: [{ characterId: 4, matrix: shifted }] };
    const nested = { matrix: identity, info: { buttonHitStates: [{ characterId: 10 }] } };
    for (const item of [direct, nested]) {
      expect(buttonHit(item, 2.5, 1.5)).toBe(true);
      expect(buttonHit(item, 5, 1.5)).toBe(false);
      expect(buttonHit(item, 7.5, 4.5)).toBe(true);
    }
    const assigned = new runtime.builtins.Sprite();
    assigned._swoofCharacterId = 4;
    assigned.width = 3;
    assigned.height = 2;
    runtime.registerAuthoredMaskSource(assigned, authoredMaskSource);
    expect(runtime.pointerMaskContains(assigned, 0.5, 0.5)).toBe(true);
    expect(runtime.pointerMaskContains(assigned, 1.5, 0.5)).toBe(false);
    const hitState = { matrix: shifted, info: { buttonHitStates: [{ characterId: 4 }] } };
    expect(buttonHit(hitState, 5, 1.5)).toBe(true);
    img._swoofMaskCoverage = '';
    expect(buttonHit(direct, 2.5, 1.5)).toBe(false);
    expect(buttonHit(hitState, 5, 1.5)).toBe(true);
  });

  it('encodes coverage for mixed alpha without adding data to opaque assets', () => {
    const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;');
    const alpha = Array.from({ length: 37 }, (_, index) => index % 4 === 0 ? 128 : 0);
    function encode(values, include) {
      const rawData = Uint8Array.from(values.flatMap(value => [0, 0, 0, value]));
      return encodeBitmap({ format: 'lossless2', width: values.length, height: 1, rawData }, null, include).maskCoverage;
    }
    expect(encode(alpha, false)).toBeUndefined();
    expect(encode(alpha.map(() => 255), true)).toBeUndefined();
    expect(encode(alpha.map(() => 0), true)).toBe('');
    const image = { _swoofMaskCoverage: encode(alpha, true) };
    expect(Buffer.from(image._swoofMaskCoverage, 'base64')).toHaveLength(5);
    expect(alpha.map((_, index) => runtime.bitmapStencilHasPixel(image, index, 0, alpha.length)))
      .toEqual(alpha.map(value => value > 0));
  });
});
