// The SWF encoder is the write side of the parser and decoders: everything it writes must read
// back as the same values.
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BitReader } from '../parser/bit-reader.js';
import { parse } from '../parser/swf-parser.js';
import { decode, readColorTransform } from '../decoder/tag-decoder.js';
import { decodeShape } from '../decoder/shape-decoder.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { BitWriter, parseColor } from '../encoder/bit-writer.js';
import { encodeShape } from '../encoder/shape-encoder.js';
import { buildSwf, withActionEnd } from '../encoder/swf-builder.js';

const zlib = data => new Uint8Array(deflateSync(data));
const read = writer => new BitReader(writer.toBytes());

describe('bit writer', () => {
  it('writes RECT, MATRIX and CXFORM as the reader reads them', () => {
    fc.assert(fc.property(
      fc.array(fc.integer({ min: -1_000_000, max: 1_000_000 }), { minLength: 4, maxLength: 4 }),
      fc.array(fc.integer({ min: -2_000_000, max: 2_000_000 }), { minLength: 4, maxLength: 4 }),
      fc.array(fc.integer({ min: -1_000_000, max: 1_000_000 }), { minLength: 2, maxLength: 2 }),
      fc.array(fc.integer({ min: -512, max: 512 }), { minLength: 8, maxLength: 8 }),
      ([xMin, xMax, yMin, yMax], scales, [tx, ty], ct) => {
        const w = new BitWriter();
        w.writeRect({ xMin, xMax, yMin, yMax });
        const [a, b, c, d] = scales.map(value => value / 65536);
        w.writeMatrix({ a, b, c, d, tx, ty });
        const transform = { rMult: ct[0], gMult: ct[1], bMult: ct[2], aMult: ct[3], rAdd: ct[4], gAdd: ct[5], bAdd: ct[6], aAdd: ct[7] };
        w.writeColorTransform(transform, true);
        const r = read(w);
        expect(r.readRect()).toEqual({ xMin, xMax, yMin, yMax });
        r.align();
        expect(r.readMatrix()).toEqual({ a, b, c, d, tx, ty });
        expect(readColorTransform(r, true)).toEqual(transform);
      },
    ));
  });

  it('reads colors in the display list formats', () => {
    expect(parseColor('#ff8000')).toEqual({ r: 255, g: 128, b: 0, a: 255 });
    expect(parseColor('rgba(1,2,3,0.5)')).toEqual({ r: 1, g: 2, b: 3, a: 128 });
    expect(parseColor(0x102030, 0.5)).toEqual({ r: 16, g: 32, b: 48, a: 128 });
  });

  it('ends action lists with ActionEndFlag only when they lack one', () => {
    expect([...withActionEnd([0x07, 0])]).toEqual([0x07, 0]);
    expect([...withActionEnd([0x07])]).toEqual([0x07, 0]);
    // Push 0 ends in a zero data byte; that is not the end flag.
    expect([...withActionEnd([0x96, 2, 0, 7, 0])]).toEqual([0x96, 2, 0, 7, 0, 0]);
  });
});

describe('shape encoder', () => {
  const draws = [
    { fill: { type: 'solid', color: '#ff0000' }, evenOdd: true, path: [['M', 0, 0], ['L', 100, 0], ['Q', 150, 50, 100, 100], ['L', 0, 100], ['Z']] },
    { fill: { type: 'linear', matrix: { a: 0.06, b: 0, c: 0, d: 0.06, tx: 50, ty: 50 }, stops: [{ ratio: 0, color: '#000000' }, { ratio: 255, color: 'rgba(255,255,255,0.5)' }], spreadMode: 0, interpolationMode: 0 },
      evenOdd: true, path: [['M', 10, 10], ['L', 40, 10], ['L', 40, 40], ['Z']] },
    { stroke: { width: 2, color: '#00ff00', cap: 'round', join: 'round' }, path: [['M', 0, 0], ['L', 3300, 4000]] },
  ];

  it('keeps DefineShape3 gradients within what SWF 6 and 7 can hold', () => {
    const notes = [];
    const stops = Array.from({ length: 12 }, (_, i) => ({ ratio: i * 20, color: '#ffffff' }));
    const gradient = [{ fill: { type: 'radial', focal: 0.5, spreadMode: 1, matrix: { a: 0.05, b: 0, c: 0, d: 0.05, tx: 0, ty: 0 }, stops }, path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }];
    const fill = decodeShape(encodeShape(1, gradient, { shapeVersion: 3, report: note => notes.push(note) }), 3).draws[0].fill;
    expect(fill.stops).toHaveLength(8);
    expect([fill.focal ?? 0, fill.spreadMode]).toEqual([0, 0]);
    expect(notes).toEqual(['Gradient focal points (need SWF 8)', 'Gradient spread and interpolation modes (need SWF 8)', 'Gradients with more than 8 colors (first 8 kept)']);
    expect(decodeShape(encodeShape(1, gradient, { shapeVersion: 4 }), 4).draws[0].fill.stops).toHaveLength(12);
  });

  for (const version of [3, 4]) {
    it(`keeps paths, fills, strokes and their order (DefineShape${version})`, () => {
      const decoded = decodeShape(encodeShape(7, draws, { shapeVersion: version }), version);
      expect(decoded.draws.map(draw => draw.fill?.type ?? 'stroke')).toEqual(['solid', 'linear', 'stroke']);
      // SWF has no close record: Z is written as the edge back to the start.
      expect(decoded.draws[0].path).toEqual([...draws[0].path.slice(0, -1), ['L', 0, 0], ['Z']]);
      expect(decoded.draws[1].fill.stops.map(stop => stop.ratio)).toEqual([0, 255]);
      expect(decoded.draws[1].fill.matrix.tx).toBeCloseTo(50);
      expect(decoded.draws[2].stroke.width).toBe(2);
      // An edge longer than a 17-bit delta is split; it still ends where it should.
      const end = decoded.draws[2].path.filter(command => command[0] !== 'M').at(-1);
      expect(end.slice(-2)).toEqual([3300, 4000]);
    });
  }
});

describe('movie builder', () => {
  it('writes a movie whose display list and scripts decode as given', async () => {
    const square = { type: 'shape', draws: [{ fill: { type: 'solid', color: '#3366ff' }, evenOdd: true, path: [['M', -10, -10], ['L', 10, -10], ['L', 10, 10], ['L', -10, 10], ['Z']] }] };
    const text = { type: 'text', kind: 'edit', bounds: { x: 0, y: 0, w: 120, h: 20 }, text: 'Score', font: '_sans', fontSize: 14, color: '#ffffff', readOnly: true, variableName: 'score', align: 'center' };
    const spriteFrames = [
      { frameIndex: 0, places: [{ depth: 1, move: false, characterId: 1, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } }], removes: [] },
      { frameIndex: 1, places: [{ depth: 1, move: true, matrix: { a: 2, b: 0, c: 0, d: 2, tx: 200, ty: 0 }, colorTransform: { rMult: 256, gMult: 256, bMult: 256, aMult: 128, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 } }], removes: [] },
    ];
    const displayList = {
      characters: { 1: square, 2: { type: 'sprite', frameCount: 2, frames: spriteFrames }, 3: text },
      frames: [
        { frameIndex: 0, label: 'start', places: [{ depth: 1, move: false, characterId: 2, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 2000, ty: 2000 }, name: 'hero' }, { depth: 2, move: false, characterId: 3, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 200 } }], removes: [] },
        { frameIndex: 1, places: [], removes: [2] },
      ],
      scenes: [{ name: 'Scene 1', offset: 0, numFrames: 2 }],
    };
    const stop = new Uint8Array([0x07, 0]);
    const tags = [
      { type: 'Sprite', characterId: 2, tags: [{ code: 1 }, { code: 12, data: stop }, { code: 1 }] },
      { type: 'ExportAssets', assets: [{ id: 2, name: 'Hero' }] },
      { type: 'PlaceObject2', depth: 1, characterId: 2, name: 'hero', clipActions: [{ eventFlags: 0x2, bytecode: stop }] },
      { type: 'ShowFrame' },
      { type: 'DoAction', bytecode: stop },
      { type: 'ShowFrame' },
    ];
    const { bytes, report } = buildSwf({ version: 6, frameSize: { xMin: 0, xMax: 8000, yMin: 0, yMax: 6000 }, frameRate: 24, background: '#102030', displayList, tags, zlib });
    expect(report).toEqual([]);

    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diagnostics);
    expect(doc.header).toMatchObject({ version: 6, frameCount: 2 });
    const decoded = decode(doc, diagnostics);
    const back = buildDisplayList(decoded.tags, decoded.symbolTable, diagnostics, { swfVersion: 6 });
    expect(back.frames[0].label).toBe('start');
    expect(back.frames[0].places.map(place => [place.depth, place.characterId, place.name])).toEqual([[1, 2, 'hero'], [2, 3, undefined]]);
    expect(back.frames[1].removes).toEqual([2]);
    expect(back.characters[2].frames[1].places[0]).toMatchObject({ depth: 1, move: true, matrix: { a: 2, d: 2, tx: 200 } });
    expect(back.characters[3]).toMatchObject({ text: 'Score', variableName: 'score', fontSize: 14 });
    const place = decoded.tags.find(tag => tag.type === 'PlaceObject2' && tag.name === 'hero');
    expect(place.clipActions.map(action => [action.eventFlags, [...action.bytecode]])).toEqual([[2, [0x07, 0]]]);
    expect(decoded.tags.find(tag => tag.type === 'ExportAssets').assets).toEqual([{ id: 2, name: 'Hero' }]);
    expect(decoded.tags.filter(tag => tag.type === 'DoAction').map(tag => [...tag.bytecode])).toEqual([[0x07, 0]]);
  });
});
