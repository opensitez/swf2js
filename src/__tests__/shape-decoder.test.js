import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { parse } from '../parser/swf-parser.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { decodeMorphShape, decodeShape } from '../decoder/shape-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { hitTestAvm1ShapeGeometry } from '../runtime/avm1-runtime.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, hitTestButtonGeometry, morphDrawsFor } from '../transpiler/timeline/timeline-codegen.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function overlappingShapeRecords(withFillStyle = true) {
  const signed = value => (value & 0x1ff).toString(2).padStart(9, '0');
  const moveTo = (x, y, selectFill) =>
    `${selectFill ? '000011' : '000001'}01001${signed(x)}${signed(y)}${selectFill ? '1' : ''}`;
  const edge = (vertical, delta) => `1101110${+vertical}${signed(delta)}`;
  const square = edge(false, 200) + edge(true, 200) + edge(false, -200) + edge(true, -200);
  const bits = moveTo(0, 0, withFillStyle) + square + moveTo(100, 100, false) + square + '000000';
  return [withFillStyle ? 0x10 : 0, ...bits.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2))];
}

async function originalShapeCharacters(filename, ids) {
  const { doc, diagnostics } = await parse(readFileSync(filename));
  const shapeCodes = [TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4];
  const symbols = new SymbolTable();
  for (const tag of doc.tags) {
    if (!shapeCodes.includes(tag.code)) continue;
    const characterId = tag.data[0] + tag.data[1] * 256;
    if (ids.includes(characterId)) symbols.set(characterId, decodeTag(tag, doc, diagnostics));
  }
  return buildDisplayList([], symbols, diagnostics).characters;
}

function renderedLinearGradientStops(characterId, characters, endpoints = []) {
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId }] }], characters,
  }, { frameCount: 1 });
  const stops = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {}, fillRect() {}, fill() {}, stroke() {},
    createLinearGradient(...coordinates) {
      endpoints.push(coordinates);
      return { addColorStop(ratio, color) { stops.push({ ratio, color }); } };
    },
  };
  class Path2D { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} }
  new Function('ctx', 'Path2D', `
    var BACKGROUND = '#000', STAGE_WIDTH = 600, STAGE_HEIGHT = 440, loaded = {};
    ${engine}
    timeline.render();
  `)(ctx, Path2D);
  return stops;
}

describe('shape-decoder', () => {
  it.each([
    { filename: 'archive/flasharchive/Tron.swf', characterId: 122, expected: [0, 179.5, 360, 179.5] },
    { filename: 'archive/Swf/strike-force-heroes-2.swf', characterId: 1887, expected: [1568.75, -192.2, 1568.75, -216.5] },
  ])('paints the authored linear gradient span in $filename shape $characterId', async ({ filename, characterId, expected }) => {
    const characters = await originalShapeCharacters(filename, [characterId]);
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId }] }],
      characters,
    }, { frameCount: 1 });
    const endpoints = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, fillRect() {}, fill() {}, stroke() {},
      createLinearGradient(...coordinates) { endpoints.push(coordinates); return { addColorStop() {} }; },
    };
    class Path2D { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#000', STAGE_WIDTH = 400, STAGE_HEIGHT = 400, loaded = {};
      ${engine}
      timeline.render();
    `)(ctx, Path2D);

    expect(endpoints[0]).toEqual(expected);
  });

  it('paints the original Plazma Burst 2 repeat gradients over their full authored extents', async () => {
    const characters = await originalShapeCharacters('archive/Swf/plazma-burst-2.swf', [5, 1154]);
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 5 }, { depth: 2, characterId: 1154 }] }],
      characters,
    }, { frameCount: 1 });
    const gradients = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, fillRect() {}, fill() {}, stroke() {},
      createLinearGradient(...coordinates) {
        const stops = [];
        gradients.push({ coordinates, stops });
        return { addColorStop(ratio, color) { stops.push([ratio, color]); } };
      },
    };
    class Path2D { moveTo() {} lineTo() {} closePath() {} }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#fff', STAGE_WIDTH = 800, STAGE_HEIGHT = 400, loaded = {};
      ${engine}
      timeline.render();
      timeline.render();
    `)(ctx, Path2D);

    expect(gradients).toHaveLength(2);
    expect(gradients[0].coordinates).toEqual([10.5, -14.5, 289.5, 264.5]);
    expect(gradients[0].stops).toHaveLength(93 * 4);
    const { coordinates, stops } = gradients[1];
    expect(coordinates).toEqual([10.5, -14.5, 613.5, 588.5]);
    expect(stops).toHaveLength(201 * 4);
    expect(stops.slice(0, 5)).toEqual([
      [0, 'rgba(0,0,0,0.8118)'],
      [100 / 255 / 201, 'rgba(0,0,0,0.8118)'],
      [105 / 255 / 201, 'rgba(0,0,0,0.8627)'],
      [1 / 201, 'rgba(0,0,0,0.8627)'],
      [1 / 201, 'rgba(0,0,0,0.8118)'],
    ]);
  });

  it.each([1, 2])('extends LineStyle2 linear spread mode %i to the stroke caps', spreadMode => {
    const bits = (number, width) => number.toString(2).padStart(width, '0');
    const bytes = values => values.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2));
    const rect = bounds => bytes(bits(13, 5) + bounds.map(value => bits(value, 13)).join(''));
    // Ten pixels per period, with period zero beginning at x = 0.
    const matrix = bytes('1' + bits(11, 5) + bits(400, 11) + bits(400, 11)
      + '0' + bits(8, 5) + bits(100, 8) + bits(0, 8));
    const line = '001001' + bits(13, 5) + bits(1200, 13) + bits(100, 13) + '1'
      + '11' + bits(10, 4) + '00' + bits(1200, 12) + '000000';
    const raw = Uint8Array.of(
      1, 0, ...rect([1160, 2440, 60, 140]), ...rect([1200, 2400, 100, 100]), 1,
      0, 1, 80, 0, 0x08, 0, 0x10, ...matrix, (spreadMode << 6) | 2,
      0, 255, 0, 0, 255, 255, 0, 255, 0, 255,
      0x01, ...bytes(line),
    );
    const shape = decodeShape(raw, 4);
    const endpoints = [];
    const stops = renderedLinearGradientStops(1, { 1: { type: 'shape', draws: shape.draws } }, endpoints);
    expect(endpoints).toEqual([[50, 0, 130, 0]]);
    expect(stops).toHaveLength(16);
    expect(stops[0]).toEqual({ ratio: 0, color: spreadMode === 1 ? '#00ff00' : '#ff0000' });
  });

  it('renders the original Avalanche 69 linear-RGB ramp within one channel level', async () => {
    const characters = await originalShapeCharacters('archive/flasharchive/Avalanche.swf', [69]);
    const stops = renderedLinearGradientStops(69, characters).map(({ ratio, color }) => {
      const [red, , , alpha] = color[0] === '#'
        ? [parseInt(color.slice(1, 3), 16), 0, 0, 1]
        : color.slice(5, -1).split(',').map(Number);
      return { ratio, red, alpha };
    });
    let maxError = 0;
    for (let i = 0; i < 512; i++) {
      const ratio = i / 512;
      const rightIndex = stops.findIndex(stop => stop.ratio > ratio);
      const left = stops[rightIndex - 1], right = stops[rightIndex];
      const t = (ratio - left.ratio) / (right.ratio - left.ratio);
      const sampled = left.red + (right.red - left.red) * t;
      const expected = 255 * (ratio <= 0.0031308 ? 12.92 * ratio : 1.055 * ratio ** (1 / 2.4) - 0.055);
      maxError = Math.max(maxError, Math.abs(expected - sampled));
      expect(left.alpha + (right.alpha - left.alpha) * t).toBeCloseTo(0.502 + 0.498 * ratio, 10);
    }
    expect(maxError).toBeLessThan(1);
  });

  it.each([0, 1])('keeps both colors at a coincident linear-RGB stop with spread mode %s', spreadMode => {
    const stops = renderedLinearGradientStops(1, {
      1: { type: 'shape', draws: [{
        path: [['M', -800, 0], ['L', 2400, 0], ['L', 2400, 20], ['L', -800, 20], ['Z']],
        fill: {
          type: 'linear', interpolationMode: 1, spreadMode,
          stops: [
            { ratio: 0, color: '#000000' }, { ratio: 128, color: '#ff0000' },
            { ratio: 128, color: '#0000ff' }, { ratio: 255, color: '#ffffff' },
          ],
        },
      }] },
    });
    const colorsAt = ratio => stops.filter(stop => stop.ratio === ratio).map(stop => stop.color);
    const hardStop = 128 / 255;
    expect(colorsAt(spreadMode ? hardStop / 2 : hardStop)).toEqual(['#ff0000', '#0000ff']);
    if (spreadMode) expect(colorsAt((1 + (1 - hardStop)) / 2)).toEqual(['#0000ff', '#ff0000']);
  });

  it('applies the radial gradient matrix independently from Plazma Burst 2 shape 304 geometry', async () => {
    const characterId = 304;
    const characters = await originalShapeCharacters('archive/Swf/plazma-burst-2.swf', [characterId]);
    const shape = characters[characterId];
    const gradient = shape.draws[0].fill.matrix;
    const engine = generateTimelineEngine({
      frames: [{ places: [{
        depth: 1, characterId, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 2000, ty: 600 },
      }] }],
      characters,
    }, { frameCount: 1 });
    let transform;
    const transforms = [], fills = [];
    const ctx = {
      save() { transforms.push(transform); },
      restore() { transform = transforms.pop(); },
      setTransform(a, b, c, d, e, f) { transform = { a, b, c, d, e, f }; },
      transform(a, b, c, d, e, f) {
        const { a: x, b: y, c: u, d: v, e: tx, f: ty } = transform;
        this.setTransform(x * a + u * b, y * a + v * b, x * c + u * d,
          y * c + v * d, x * e + u * f + tx, y * e + v * f + ty);
      },
      fillRect() {}, stroke() {},
      createRadialGradient(...coordinates) { return { coordinates, addColorStop() {} }; },
      fill(path, rule) { fills.push({ path, rule, transform, style: this.fillStyle }); },
    };
    class Path2D {
      moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {}
      addPath(source, inverse) { this.source = source; this.inverse = inverse; }
    }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#000', STAGE_WIDTH = 500, STAGE_HEIGHT = 500, loaded = {};
      ${engine}
      timeline.render();
    `)(ctx, Path2D);

    const first = fills[0];
    expect(first.transform).toEqual({
      a: gradient.a, b: gradient.b, c: gradient.c, d: gradient.d, e: 100 + gradient.tx, f: 30 + gradient.ty,
    });
    expect(first.style.coordinates).toEqual([0, 0, 0, 0, 0, 819.2]);
    expect(first.rule).toBe('evenodd');
    expect(first.path.source).toBeInstanceOf(Path2D);
    const [x, y] = shape.draws[0].path[0].slice(1);
    const point = (m, x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
    const mapped = point(first.transform, ...point(first.path.inverse, x, y));
    expect(mapped[0]).toBeCloseTo(100 + x);
    expect(mapped[1]).toBeCloseTo(30 + y);
    expect(fills[1].transform).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 100, f: 30 });
  });

  it('reflects the original Super Mario 63 focal gradient from its authored first circle', async () => {
    const characterId = 5228;
    const characters = await originalShapeCharacters('archive/flasharchive/Super Mario 63.swf', [characterId]);
    const shape = characters[characterId];
    const draw = shape.draws.find(draw => draw.fill?.type === 'radial' && draw.fill.spreadMode === 1);
    const { matrix, focal, stops: authoredStops } = draw.fill;
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId }] }],
      characters: { [characterId]: { ...shape, draws: [draw] } },
    }, { frameCount: 1 });
    let circles;
    const stops = [];
    const ctx = {
      save() {}, restore() {}, fillRect() {}, setTransform() {}, fill() {},
      createRadialGradient(...coordinates) {
        circles = coordinates;
        return { addColorStop(ratio, color) { stops.push([ratio, color]); } };
      },
    };
    class Path2D { moveTo() {} lineTo() {} closePath() {} }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#000', STAGE_WIDTH = 500, STAGE_HEIGHT = 500, loaded = {};
      ${engine}
      timeline.render();
    `)(ctx, Path2D);

    const [startX, startY, startRadius, endX, endY, endRadius] = circles;
    const radius = 819.2 * matrix.a;
    const [firstRing, firstRingColor] = stops[1];
    expect(startX).toBeCloseTo(matrix.tx + focal * radius);
    expect(startY).toBeCloseTo(matrix.ty);
    expect(startRadius).toBe(0);
    expect(startX + (endX - startX) * firstRing).toBeCloseTo(matrix.tx);
    expect(startY + (endY - startY) * firstRing).toBeCloseTo(matrix.ty);
    expect(endRadius * firstRing).toBeCloseTo(radius);
    expect(firstRingColor).toBe(authoredStops[1].color);
    expect(stops.slice(2, 4)).toEqual([
      [firstRing, authoredStops[1].color],
      [2 * firstRing, authoredStops[0].color],
    ]);
  });

  it.each([[3, false], [4, false], [4, true]])('uses the authored fill rule for DefineShape%s with winding flag %s', (version, winding) => {
    const rect = [0x08, 0];
    const shape4Fields = version === 4 ? [...rect, winding ? 0x04 : 0] : [];
    const body = [1, 0, ...rect, ...shape4Fields, 1, 0, 255, 0, 0, 255, 0, ...overlappingShapeRecords()];
    const decoded = decodeShape(new Uint8Array(body), version);
    expect(decoded.evenOdd).toBe(!winding);

    const characters = { 1: { type: 'shape', ...decoded } };
    const engine = generateTimelineEngine({ frames: [{ places: [{ depth: 1, characterId: 1 }] }], characters }, { frameCount: 1 });
    const fillRules = [];
    const ctx = { save() {}, restore() {}, fillRect() {}, setTransform() {}, fill(_, rule) { fillRules.push(rule); } };
    class Path2D { moveTo() {} lineTo() {} closePath() {} }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#fff', STAGE_WIDTH = 20, STAGE_HEIGHT = 20, FRAME_RATE = 24, loaded = {};
      ${engine}
      timeline.render();
    `)(ctx, Path2D);
    expect(fillRules).toEqual([winding ? 'nonzero' : 'evenodd']);

    for (const [x, y, expected] of [[2, 2, true], [7, 7, winding], [12, 12, true], [17, 17, false]]) {
      expect(hitTestAvm1ShapeGeometry(characters, 1, { x, y })).toBe(expected);
      expect(hitTestButtonGeometry(characters, 1, null, x, y)).toBe(expected);
    }
  });

  it('keeps the default fill rule through morph interpolation', () => {
    const rect = [0x08, 0];
    const start = [1, 0, 255, 0, 0, 255, 0, 0, 255, 255, 0, ...overlappingShapeRecords()];
    const body = new Uint8Array([1, 0, ...rect, ...rect, start.length, 0, 0, 0, ...start, ...overlappingShapeRecords(false)]);
    const decoded = decodeMorphShape(body);
    const morph = { startDraws: decoded.startDraws, endDraws: decoded.endDraws };
    expect([0, 32768, 65535].map(ratio => morphDrawsFor({ morph }, ratio)[0].evenOdd)).toEqual([true, true, true]);
  });

  it('decodes all age-of-war DefineShape tags into path draws', async () => {
    const diag = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/age-of-war.swf'));
    const { doc } = await parse(bytes, diag);
    const { symbolTable } = decode(doc, diag);

    let shapes = 0;
    let draws = 0;
    for (const id of symbolTable.ids()) {
      const c = symbolTable.get(id);
      if (c.type !== 'Shape') continue;
      shapes++;
      const decoded = decodeShape(c.rawData, c.version);
      expect(decoded.draws.length).toBeGreaterThan(0);
      draws += decoded.draws.length;
      const first = decoded.draws[0];
      expect(first.path[0][0]).toBe('M');
      if (first.fill) {
        expect(['solid', 'linear', 'radial', 'bitmap']).toContain(first.fill.type);
      }
    }
    expect(shapes).toBeGreaterThan(100);
    expect(draws).toBeGreaterThan(shapes);
  });

  it('embeds draws on display-list shape characters', async () => {
    const diag = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/age-of-war.swf'));
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const { characters } = buildDisplayList(tags, symbolTable, diag);
    const shaped = Object.values(characters).filter((c) => c.type === 'shape' && c.draws?.length);
    expect(shaped.length).toBeGreaterThan(100);
    expect(shaped[0].draws[0].path[0][0]).toBe('M');
  });

  it('decodes drawable start and end states for Plazma Burst morphs', async () => {
    const diag = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const { characters } = buildDisplayList(tags, symbolTable, diag);
    const morphs = Object.values(characters).filter((c) => c.morph);
    expect(morphs.length).toBeGreaterThan(0);
    for (const morph of morphs) {
      expect(morph.morph.startDraws.length).toBeGreaterThan(0);
      expect(morph.morph.endDraws.length).toBe(morph.morph.startDraws.length);
      expect(morph.morph.startDraws[0].path[0][0]).toBe('M');
    }
    expect(diag.warnings().filter((item) => item.message.includes('MorphShape'))).toHaveLength(0);
  });
});
