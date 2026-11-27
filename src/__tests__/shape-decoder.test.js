import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { decodeShape } from '../decoder/shape-decoder.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('shape-decoder', () => {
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
