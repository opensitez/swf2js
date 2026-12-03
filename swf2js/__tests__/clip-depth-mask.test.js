import { describe, expect, it } from 'vitest';
import * as acorn from 'acorn';
import { hitTestAvm1ShapeGeometry } from '../runtime/avm1-runtime.js';
import { collectClipDepthMasks, generateTimelineEngine, hitTestButtonGeometry } from '../transpiler/timeline/timeline-codegen.js';

const matrix = (tx = 0, ty = 0, a = 1, d = 1) => ({ a, b: 0, c: 0, d, tx, ty });

describe('nested clip-depth masks', () => {
  it('treats zero ClipDepth as an ordinary placement and clears an existing mask on a move', () => {
    const path = [['M', 0, 0], ['L', 4, 0], ['L', 4, 4], ['L', 0, 4], ['Z']];
    const frames = [
      { frameIndex: 0, places: [
        { depth: 1, characterId: 2, clipDepth: 2 },
        { depth: 2, characterId: 2, matrix: matrix(120) },
        { depth: 3, characterId: 2, clipDepth: 0, matrix: matrix(240) },
      ] },
      { frameIndex: 1, places: [{ depth: 1, move: true, clipDepth: 0 }] },
    ];
    const characters = {
      1: { type: 'sprite', frames },
      2: { type: 'shape', draws: [{ fill: { type: 'solid' }, path }] },
    };
    const engine = generateTimelineEngine({ frames, characters }, { frameCount: 2, frameRate: 24 });
    const masksAt = new Function(`
      var ctx = null, loaded = {}, STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 24;
      ${engine}
      return function (frame) {
        timeline.frame = frame;
        timeline.rebuild();
        const nested = spritePlacementsAtFrame(CHARACTERS[1].frames, frame);
        return [displayList, nested].map(entries => [entries[1].clipDepth, entries[3].clipDepth]);
      };
    `)();
    expect(masksAt(0)).toEqual([[2, undefined], [2, undefined]]);
    expect(masksAt(1)).toEqual([[undefined, undefined], [undefined, undefined]]);
    for (const [frame, expected] of [[0, [false, false, true]], [1, [true, true, true]]]) {
      const spritePlay = { 1: { frame } };
      const samples = [2, 8, 14];
      expect(samples.map(x => hitTestButtonGeometry(characters, 1, null, x, 2, spritePlay))).toEqual(expected);
      expect(samples.map(x => hitTestAvm1ShapeGeometry(characters, 1, { x, y: 2 }, null, spritePlay))).toEqual(expected);
    }
  });

  it('collects every active mask and composes it into the parent sprite transform', () => {
    const entries = {
      1: { characterId: 10, clipDepth: 5, matrix: matrix(100, 200) },
      2: { characterId: 11, clipDepth: 4, matrix: matrix(20, 30, 2, 3) },
      3: { characterId: 12, clipDepth: 3, matrix: matrix(900, 900) },
      4: { characterId: 13, matrix: matrix(0, 0) },
    };
    const masks = collectClipDepthMasks(4, entries, matrix(10, 15, 4, 5));

    expect(masks.map(({ characterId, depth }) => [characterId, depth])).toEqual([[10, 1], [11, 2]]);
    expect(masks[0].matrix).toEqual(matrix(410, 1015, 4, 5));
    expect(masks[1].matrix).toEqual(matrix(90, 165, 8, 15));
  });

  it('clips an aggregate sprite hit through its internal vector masks without treating strokes as stencil coverage', () => {
    const square = {
      type: 'shape',
      draws: [{ fill: { type: 'solid' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['L', 0, 10], ['Z']] }],
    };
    const narrowStencil = {
      type: 'shape',
      draws: [{ fill: { type: 'solid' }, path: [['M', 0, 0], ['L', 4, 0], ['L', 0, 4], ['Z']] }],
    };
    const characters = {
      1: { type: 'sprite', frames: [{ places: [
        { depth: 1, characterId: 2, clipDepth: 2, matrix: matrix(100) },
        { depth: 2, characterId: 3, matrix: matrix(100) },
      ] }] },
      2: narrowStencil,
      3: square,
    };
    expect(hitTestButtonGeometry(characters, 1, matrix(), 6, 1)).toBe(true);
    expect(hitTestButtonGeometry(characters, 1, matrix(), 8, 3)).toBe(false);
    expect(hitTestButtonGeometry(characters, 1, matrix(), 13, 1)).toBe(false);
    narrowStencil.draws[0].fill = null;
    narrowStencil.draws[0].stroke = { width: 6, startCap: 0, endCap: 0, joinStyle: 0 };
    expect(hitTestButtonGeometry(characters, 1, matrix(), 6, 1)).toBe(false);
  });

  it('emits nested mask stacks and destination-in composition in valid timeline code', () => {
    const fixture = {
      frames: [{ frameIndex: 0, places: [{ depth: 1, characterId: 1 }], removes: [] }],
      characters: {
        1: { type: 'sprite', frames: [{
          frameIndex: 0,
          places: [
            { depth: 1, characterId: 10, matrix: matrix(2, 3), clipDepth: 3 },
            { depth: 2, characterId: 11, matrix: matrix(4, 5), clipDepth: 3 },
            { depth: 3, characterId: 12, matrix: matrix(6, 7) },
          ],
          removes: [],
        }] },
        10: { type: 'shape', draws: [] },
        11: { type: 'shape', draws: [] },
        12: { type: 'shape', draws: [] },
      },
    };
    const engine = generateTimelineEngine(fixture, {
      frameRate: 24, frameCount: 1, stageW: 320, stageH: 240, backgroundColor: '#000',
    });

    expect(engine).toContain('var clipDepthMasks = function collectClipDepthMasks');
    expect(engine).toContain('maskInstances: nestedClipMasks.concat(entry.maskInstances || [])');
    expect(engine).toContain('compositeTimelineMasks(effectCtx, placeEffects.maskInstances, nest | 0, maskBounds)');
    expect(engine).toContain("globalCompositeOperation = 'destination-in'");
    expect(() => acorn.parse(engine, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('drops a clip-depth mask after its placement is released', () => {
    const entry = { 1: { characterId: 9, clipDepth: 4, matrix: matrix() } };
    const live = { _swoofAs3TimelineAttached: true, parent: {} };
    expect(collectClipDepthMasks(2, entry, null, () => live)).toHaveLength(1);
    const released = { _swoofReleasedFromTimeline: true, _swoofAs3TimelineAttached: true, parent: null };
    expect(collectClipDepthMasks(2, entry, null, () => released)).toEqual([]);
  });
});
