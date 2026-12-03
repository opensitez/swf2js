import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import * as acorn from 'acorn';

describe('display-list', () => {
  it('builds frames and characters for age-of-war.swf', async () => {
    const diag = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/age-of-war.swf'));
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const { frames, characters } = buildDisplayList(tags, symbolTable, diag);

    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0].places.length + frames.reduce((n, f) => n + f.places.length, 0)).toBeGreaterThan(0);
    expect(Object.keys(characters).length).toBeGreaterThan(10);

    // Symbol table must not treat PlaceObject as a character
    for (const c of Object.values(characters)) {
      expect(c.type).not.toMatch(/^PlaceObject/);
    }

    const sprites = Object.values(characters).filter((c) => c.type === 'sprite');
    expect(sprites.length).toBeGreaterThan(0);
    expect(sprites.some((s) => s.frames && s.frames.length > 0)).toBe(true);

    const engine = generateTimelineEngine(
      { frames, characters },
      { frameRate: 24, frameCount: frames.length, stageW: 650, stageH: 450, backgroundColor: '#000' }
    );
    expect(engine).toContain('var FRAMES =');
    expect(engine).toContain('var FRAME_SCRIPTS =');
    expect(engine).toContain('drawCharacter');
    expect(engine).toContain('enter: function');
    expect(() => acorn.parse(engine, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('decodes static text and EditText flags for Pacman and Learn to Fly', async () => {
    const fixtures = [
      {
        file: 'archive/flasharchive/Pacman.swf',
        staticText: ['29', 'PLAY GAME'],
        editText: { id: '22', variableName: 'kval', wordWrap: false, multiline: false, html: false, hasText: false },
      },
      {
        file: 'archive/Swf/learn-to-fly.swf',
        staticText: ['33', 'LEARN TO FLY'],
        editText: { id: '329', variableName: '_root.casha', wordWrap: true, multiline: true, html: true, hasText: true },
      },
    ];

    for (const fixture of fixtures) {
      const diag = new DiagnosticsCollector();
      const bytes = new Uint8Array(readFileSync(fixture.file));
      const { doc } = await parse(bytes, diag);
      const { tags, symbolTable } = decode(doc, diag);
      const { characters } = buildDisplayList(tags, symbolTable, diag);

      const [staticId, staticText] = fixture.staticText;
      expect(characters[staticId].kind).toBe('static');
      expect(characters[staticId].text).toBe(staticText);

      const field = characters[fixture.editText.id];
      expect(field.kind).toBe('edit');
      expect(field.variableName).toBe(fixture.editText.variableName);
      expect(field.readOnly).toBe(true);
      expect(field.editable).toBe(false);
      expect(field.border).toBe(false);
      expect(field.multiline).toBe(fixture.editText.multiline);
      expect(field.wordWrap).toBe(fixture.editText.wordWrap);
      expect(field.html).toBe(fixture.editText.html);
      expect(field.hasText).toBe(fixture.editText.hasText);
      if (fixture.editText.html) expect(field.text).toContain('<font');
    }
  });
});
