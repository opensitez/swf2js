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

describe('shape-decoder', () => {
  it.each([
    { filename: 'flasharchive/Tron.swf', characterId: 122, expected: [0, 179.5, 360, 179.5] },
    { filename: 'Swf/strike-force-heroes-2.swf', characterId: 1887, expected: [1568.75, -192.2, 1568.75, -216.5] },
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
    const characters = await originalShapeCharacters('Swf/plazma-burst-2.swf', [5, 1154]);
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

  it('applies the radial gradient matrix independently from Plazma Burst 2 shape 304 geometry', async () => {
    const characterId = 304;
    const characters = await originalShapeCharacters('Swf/plazma-burst-2.swf', [characterId]);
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
    const bytes = new Uint8Array(readFileSync('Swf/age-of-war.swf'));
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
    const bytes = new Uint8Array(readFileSync('Swf/age-of-war.swf'));
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const { characters } = buildDisplayList(tags, symbolTable, diag);
    const shaped = Object.values(characters).filter((c) => c.type === 'shape' && c.draws?.length);
    expect(shaped.length).toBeGreaterThan(100);
    expect(shaped[0].draws[0].path[0][0]).toBe('M');
  });

  it('decodes drawable start and end states for Plazma Burst morphs', async () => {
    const diag = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('Swf/plazma-burst-2.swf'));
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
