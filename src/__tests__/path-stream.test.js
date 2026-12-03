import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { decodeShape } from '../decoder/shape-decoder.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { decodePath, hydrateTimelineGeometry, isEncodablePath, PathWriter } from '../../swooflib/path-stream.js';
import { serializeTimelineData } from '../transpiler/timeline/timeline-codegen.js';

const twips = fc.integer({ min: -2_000_000, max: 2_000_000 }).map(value => value / 20);
const command = fc.oneof(
  fc.tuple(fc.constant('M'), twips, twips),
  fc.tuple(fc.constant('L'), twips, twips),
  fc.tuple(fc.constant('Q'), twips, twips, twips, twips),
  fc.constant(['Z']),
);

function roundTrip(path) {
  const writer = new PathWriter(4);
  const offset = writer.path(path);
  return decodePath(writer.take(), offset);
}

describe('path stream', () => {
  it('round-trips any path on the twip grid', () => {
    fc.assert(fc.property(fc.array(command, { maxLength: 60 }), path => {
      expect(isEncodablePath(path)).toBe(true);
      expect(roundTrip(path)).toEqual(path);
    }));
  });

  it('rejects coordinates off the twip grid and unknown commands', () => {
    expect(isEncodablePath([['L', 1.01, 2]])).toBe(false);
    expect(isEncodablePath([['C', 0, 0, 1, 1, 2, 2]])).toBe(false);
    expect(isEncodablePath([['L', 1]])).toBe(false);
  });

  it('round-trips every shape in the demo SWFs', async () => {
    const dir = new URL('../../demos/', import.meta.url);
    let shapes = 0;
    for (const name of readdirSync(dir).filter(file => file.endsWith('.swf'))) {
      const diagnostics = new DiagnosticsCollector();
      const { doc } = await parse(new Uint8Array(readFileSync(new URL(name, dir))), diagnostics);
      const { tags } = decode(doc, diagnostics);
      for (const tag of tags.filter(tag => tag?.type === 'Shape')) {
        for (const draw of decodeShape(tag.rawData, tag.version || 1).draws) {
          expect(roundTrip(draw.path)).toEqual(draw.path);
          shapes++;
        }
      }
    }
    expect(shapes).toBeGreaterThan(100);
  });

  it('serializes shapes as geometry references and hydrates them lazily', () => {
    const path = [['M', 0, 0], ['L', 10.5, 0], ['Q', 12, 3, 10.5, 6.05], ['Z']];
    const displayList = {
      frames: [{ places: [], removes: [] }],
      characters: {
        1: { type: 'shape', bounds: {}, draws: [{ fill: { type: 'solid', color: '#ff0000' }, path }], evenOdd: false },
        2: { type: 'shape', bounds: {}, morph: { startDraws: [], endDraws: [] }, draws: [{ path: [['L', 0.013, 0]] }] },
      },
    };
    const serialized = serializeTimelineData(displayList, { frameCount: 1, geometry: true });
    const characters = JSON.parse(serialized.characters);
    expect(characters[1].draws[0].path).toBeUndefined();
    expect(characters[1].draws[0].p).toEqual([0, 0]);
    expect(characters[2].draws[0].path).toEqual([['L', 0.013, 0]]);
    expect(displayList.characters[1].draws[0].path).toBe(path);

    const data = { characters, geometry: JSON.parse(serialized.geometry) };
    hydrateTimelineGeometry(data);
    expect(data.geometry).toBeNull();
    const draw = data.characters[1].draws[0];
    expect(Object.assign({}, draw).path).toEqual(path);
    expect(draw.path).toBe(draw.path);
    draw.path = [];
    expect(draw.path).toEqual([]);
  });
});
