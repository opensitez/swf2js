import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runInNewContext } from 'node:vm';
import * as acorn from 'acorn';
import { alignMorphDraws, decodeMorphShape } from '../decoder/shape-decoder.js';
import { parse } from '../parser/swf-parser.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { hitTestAvm1ShapeGeometry } from '../runtime/avm1-runtime.js';
import { generateTimelineEngine, hitTestButtonGeometry, morphBoundsFor, morphDrawsFor } from '../transpiler/timeline/timeline-codegen.js';

const signature = (path) => path.map((command) => [command[0], command.length]);

function bitsToBytes(bits) {
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).padEnd(8, '0'), 2));
  return bytes;
}

function morphShape2WithFilledLine(start = '11000010100', end = start) {
  const bytes = [1, 0, 0x08, 0, 0x08, 0, 0x08, 0, 0x08, 0, 0];
  const offsetIndex = bytes.length;
  bytes.push(0, 0, 0, 0);
  bytes.push(0); // no morph fill styles
  bytes.push(1, 20, 0, 40, 0); // one MorphLineStyle2, width 1px → 2px
  bytes.push(...bitsToBytes('10' + '10' + '1' + '1' + '0' + '1' + '00000' + '1' + '00'));
  bytes.push(0x80, 0x02); // miter factor 2.5
  bytes.push(0, 255, 0, 0, 255, 0, 0, 255, 255); // MorphFill solid: red → blue
  const startEdges = [0x01, ...bitsToBytes('0010001' + start + '000000')];
  const endEdges = [0, ...bitsToBytes(end + '000000')];
  const endEdgesOffset = bytes.length + startEdges.length - (offsetIndex + 4);
  bytes[offsetIndex] = endEdgesOffset & 255;
  bytes[offsetIndex + 1] = (endEdgesOffset >>> 8) & 255;
  bytes[offsetIndex + 2] = (endEdgesOffset >>> 16) & 255;
  bytes[offsetIndex + 3] = (endEdgesOffset >>> 24) & 255;
  return new Uint8Array([...bytes, ...startEdges, ...endEdges]);
}

describe('morph contour alignment', () => {
  it('resamples compatible closed contours with different segment counts', () => {
    const pair = alignMorphDraws(
      [{ path: [['M', 0, 0], ['L', 10, 0], ['L', 5, 10], ['Z']], fill: { type: 'solid', color: '#000' } }],
      [{ path: [['M', 2, 1], ['L', 12, 1], ['L', 12, 8], ['L', 2, 8], ['Z']], fill: { type: 'solid', color: '#fff' } }],
    );

    expect(signature(pair.start[0].path)).toEqual(signature(pair.end[0].path));
    expect(pair.start[0].path[0]).toEqual(['M', 0, 0]);
    expect(pair.end[0].path[0]).toEqual(['M', 2, 1]);
    expect(pair.start[0].endpointPath).toHaveLength(4);
    expect(pair.end[0].endpointPath).toHaveLength(5);
    expect(pair.start[0].path.at(-1)).toEqual(['Z']);
    expect(pair.end[0].path.at(-1)).toEqual(['Z']);
  });

  it('aligns quadratic and line segmentation while preserving open contours', () => {
    const pair = alignMorphDraws(
      [{ path: [['M', 0, 0], ['Q', 5, 10, 10, 0]] }],
      [{ path: [['M', 0, 1], ['L', 3, 5], ['L', 7, 5], ['L', 10, 1]] }],
    );

    expect(signature(pair.start[0].path)).toEqual(signature(pair.end[0].path));
    expect(pair.start[0].path[0][0]).toBe('M');
    expect(pair.start[0].path.at(-1)[0]).toBe('L');
    for (const command of [...pair.start[0].path, ...pair.end[0].path]) {
      expect(command.slice(1).every(Number.isFinite)).toBe(true);
    }
  });

  it('decodes paired MorphLineStyle2 fill and line attributes at both endpoints', () => {
    const morph = decodeMorphShape(morphShape2WithFilledLine(), 2);
    expect(morph.startDraws[0].stroke).toMatchObject({
      width: 1,
      fill: { type: 'solid', color: '#ff0000' },
      startCap: 2,
      endCap: 0,
      joinStyle: 2,
      miterLimit: 2.5,
      noHScale: true,
      pixelHinting: true,
    });
    expect(morph.endDraws[0].stroke).toMatchObject({
      width: 2,
      fill: { type: 'solid', color: '#0000ff' },
    });
  });

  it('retains matching stroke breaks from both authored morph endpoints', () => {
    const bits = value => (value & 255).toString(2).padStart(8, '0');
    const edges = (x, y) => '11011000' + bits(x) + '00000101000' + bits(x) + bits(0) + '11011001' + bits(y);
    const morph = decodeMorphShape(morphShape2WithFilledLine(edges(20, 20), edges(40, 60)), 2);
    expect(morph.startDraws[0].path).toEqual([['M', 0, 0], ['L', 1, 0], ['M', 1, 0], ['L', 1, 1]]);
    expect(morph.endDraws[0].path).toEqual([['M', 0, 0], ['L', 2, 0], ['M', 2, 0], ['L', 2, 3]]);
  });

  it('keeps paired paths aligned across real MorphShape corpus entries', async () => {
    const bytes = new Uint8Array(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { doc } = await parse(bytes);
    const { tags, symbolTable } = decode(doc);
    const { characters } = buildDisplayList(tags, symbolTable);
    const morphs = Object.values(characters).filter((character) => character.morph);
    expect(morphs.length).toBeGreaterThan(0);
    for (const morph of morphs) {
      for (let i = 0; i < morph.morph.startDraws.length; i++) {
        expect(signature(morph.morph.startDraws[i].path)).toEqual(signature(morph.morph.endDraws[i].path));
      }
    }
  });

  it('emits interpolation for MorphLineStyle2 fill and style attributes', () => {
    const engine = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 24, frameCount: 1, stageW: 320, stageH: 240, backgroundColor: '#000',
    });
    expect(engine).toContain('fill: a.stroke.fill && b.stroke.fill ? interpolateMorphFill');
    expect(engine).toContain('joinStyle: ratio < 0.5 ? a.stroke.joinStyle : b.stroke.joinStyle');
    expect(engine).toContain('miterLimit: a.stroke.miterLimit != null && b.stroke.miterLimit != null');
    expect(engine).toContain('if (ratio <= 0) return start.map');
    expect(() => acorn.parse(engine, { ecmaVersion: 2020 })).not.toThrow();
  });
});

describe('live morph geometry', () => {
  const rectangle = (x, width) => [['M', x, 0], ['L', x + width, 0], ['L', x + width, 10], ['L', x, 10], ['Z']];

  it.each([
    {
      file: 'archive/flasharchive/Super Mario 63.swf', sprite: 6420, morph: 6417, avm1: true,
      startFrame: 5, finishFrame: 64, originalWidth: 53, point: [250, -8],
      hitsAtStart: false,
    },
    {
      file: 'archive/Swf/age-of-war.swf', sprite: 69, morph: 63, avm1: true,
      startFrame: 383, finishFrame: 606, originalWidth: 55.55, point: [20, 0],
      hitsAtStart: true,
    },
    {
      file: 'archive/Swf/plazma-burst-2.swf', sprite: 932, morph: 931, avm1: false,
      startFrame: 1, finishFrame: 26, originalWidth: 332, point: [120, 0],
      hitsAtStart: true,
    },
  ])('keeps Flash script bounds and tests points against live artwork for $file morph $morph', async ({
    file, sprite, morph, avm1, startFrame, finishFrame, originalWidth, point, hitsAtStart,
  }) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const symbols = new SymbolTable();
    for (const raw of doc.tags) {
      const id = raw.data[0] | (raw.data[1] << 8);
      if ((id === sprite && raw.code === TAG.DefineSprite) ||
          (id === morph && [TAG.DefineMorphShape, TAG.DefineMorphShape2].includes(raw.code))) {
        symbols.set(id, decodeTag(raw, doc, diagnostics));
      }
    }
    const { characters } = buildDisplayList([], symbols, diagnostics);
    const decoded = decodeMorphShape(symbols.get(morph).rawData, symbols.get(morph).version);
    expect(characters[morph].morph.endBounds).toEqual({
      x: decoded.endBounds.xMin / 20, y: decoded.endBounds.yMin / 20,
      w: (decoded.endBounds.xMax - decoded.endBounds.xMin) / 20,
      h: (decoded.endBounds.yMax - decoded.endBounds.yMin) / 20,
    });
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: sprite, name: 'artwork' }] }], characters,
    }, { frameCount: 1 });
    const context = { requestAnimationFrame: () => 1, ctx: null, loaded: {} };
    context.window = context;
    const clip = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      ${avm1 ? AVM1_RUNTIME_STUB : 'var root = __swoof_swflib.stage.addChild(new MovieClip());'}
      var __swoof_root = timeline;
      window.__swoof = { root, timeline };
      timeline.enter();
      root.artwork;
    `, context);

    const width = () => avm1 ? clip._width : clip.width;
    const boundsWidth = () => {
      const bounds = clip.getBounds(clip);
      return avm1 ? bounds.xMax - bounds.xMin : bounds.width;
    };
    const hit = () => avm1 ? clip.hitTest(...point, false) : clip.hitTestPoint(...point, false);
    clip.gotoAndStop(startFrame);
    expect(width()).toBeCloseTo(originalWidth);
    expect(boundsWidth()).toBeCloseTo(originalWidth);
    expect(hit()).toBe(hitsAtStart);
    clip.gotoAndStop(finishFrame);
    expect(width()).toBeCloseTo(originalWidth);
    expect(boundsWidth()).toBeCloseTo(originalWidth);
    expect(hit()).toBe(!hitsAtStart);
    clip.gotoAndStop(startFrame);
    expect(width()).toBeCloseTo(originalWidth);
    expect(hit()).toBe(hitsAtStart);
  });

  it('uses quadratic extrema between the authored endpoint rectangles', () => {
    const fill = { type: 'solid', color: '#000000' };
    const startDraws = [{ fill, path: [['M', 0, 0], ['Q', 5, 10, 10, 0], ['Z']] }];
    const endDraws = [{ fill, path: [['M', 20, 0], ['Q', 25, 30, 30, 0], ['Z']] }];
    const bounds = { x: -1, y: -1, w: 12, h: 7 };
    const endBounds = { x: 19, y: -1, w: 12, h: 17 };
    const info = { bounds, morph: { startDraws, endDraws, endBounds } };

    expect(morphBoundsFor(info, 0)).toEqual(bounds);
    expect(morphBoundsFor(info, 65535 / 2)).toEqual({ x: 10, y: 0, w: 10, h: 10 });
    expect(morphBoundsFor(info, 65535)).toEqual(endBounds);
  });

  it('reports the original MorphShape2 edge rectangle to getRect as the displayed shape expands', () => {
    const fill = { type: 'solid', color: '#000000' };
    const characters = { 1: { type: 'shape', bounds: { x: -1, y: -1, w: 12, h: 12 },
      morph: { startEdgeBounds: { x: 0, y: 0, w: 10, h: 10 }, endBounds: { x: 0, y: 0, w: 30, h: 10 },
        startDraws: [{ path: rectangle(0, 10), fill }], endDraws: [{ path: rectangle(0, 30), fill }] } },
      2: { type: 'sprite', frameCount: 1, frames: [{ places: [{ depth: 1, characterId: 1, ratio: 65535 }] }] } };
    const engine = generateTimelineEngine({ characters, frames: [{ places: [{ depth: 1, characterId: 2, name: 'art' }] }] }, { frameCount: 1 });
    const context = { requestAnimationFrame: () => 0, ctx: null, loaded: {} };
    context.window = context;
    const clip = runInNewContext(`${SWFLIB_SOURCE}\n${engine}
      var root = __swoof_swflib.stage.addChild(new MovieClip()); var __swoof_root = timeline;
      window.__swoof = { root, timeline }; timeline.enter(); root.art;`, context);
    expect(clip.getBounds(clip).width).toBe(12);
    expect(clip.getRect(clip).width).toBe(10);
    expect(clip.hitTestPoint(20, 5, false)).toBe(true);
  });

  it('preserves focal and gradient modes for interpolated fills and strokes', () => {
    function draw(x, focal, color, width) {
      const fill = { type: 'radial', focal, spreadMode: 1, interpolationMode: 1,
        matrix: { a: 1, b: 0, c: 0, d: 1, tx: x, ty: 0 }, stops: [{ ratio: x, color }] };
      return { path: rectangle(x, 10), fill, stroke: { width, fill }, evenOdd: true };
    }
    const start = draw(0, -0.5, 'rgb(0,0,0)', 2);
    const end = draw(20, 0.75, 'rgba(255,255,255,0.5)', 6);
    const info = { morph: { startDraws: [start], endDraws: [end] } };
    expect(morphDrawsFor(info, 0)[0]).toBe(start);
    expect(morphDrawsFor(info, 65535)[0]).toBe(end);
    const ratio = 65535 / 2;
    const middle = morphDrawsFor(info, ratio);
    expect(morphDrawsFor(info, ratio)).toBe(middle);
    const fill = { focal: 0.125, spreadMode: 1, interpolationMode: 1, matrix: { tx: 10 },
      stops: [{ ratio: 10, color: 'rgba(128,128,128,0.75)' }] };
    expect(middle[0]).toMatchObject({ path: rectangle(10, 10), fill, stroke: { width: 4, fill }, evenOdd: true });
  });

  it('updates nested stencil hits when ratio-only placements move a morph mask', () => {
    const fill = { type: 'solid', color: '#ffffff' };
    const startDraws = [{ path: rectangle(0, 10), fill }];
    const endDraws = [{ path: rectangle(20, 10), fill }];
    const characters = {
      1: { type: 'shape', draws: startDraws, morph: { startDraws, endDraws } },
      2: { type: 'shape', draws: [{ path: rectangle(0, 40), fill }] },
      3: { type: 'sprite', frames: [
        { places: [{ depth: 1, characterId: 1, clipDepth: 2, ratio: 0 }, { depth: 2, characterId: 2 }] },
        { places: [{ depth: 1, move: true, ratio: 32768 }] },
        { places: [{ depth: 1, move: true, ratio: 65535 }] },
        { places: [{ depth: 1, move: true, ratio: 0 }] },
      ] },
    };
    for (const [frame, visiblePoint] of [[0, 5], [1, 15], [2, 25], [3, 5]]) {
      const playheads = { 3: { frame } };
      const points = [5, 15, 25];
      const expected = points.map(x => x === visiblePoint);
      expect(points.map(x => hitTestButtonGeometry(characters, 3, null, x, 4, playheads))).toEqual(expected);
      expect(points.map(x => hitTestAvm1ShapeGeometry(characters, 3, { x, y: 4 }, null, playheads))).toEqual(expected);
    }
  });
});
