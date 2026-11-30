import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import * as acorn from 'acorn';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function visit(node, ancestors, callback) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') callback(node, ancestors);
  const nextAncestors = typeof node.type === 'string' ? [...ancestors, node] : ancestors;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') visit(child, nextAncestors, callback);
    } else if (value && typeof value.type === 'string') {
      visit(value, nextAncestors, callback);
    }
  }
}

describe('Bubble Tanks 2 AVM1 frame 0', () => {
  it('exits the authored DataObject loop on validation failure and retries bounded successes', async () => {
    const { doc } = await parse(new Uint8Array(readFileSync('archive/Swf/bubble-tanks-2.swf')));
    const initAction = decode(doc).tags.find(tag => tag.type === 'DoInitAction' && tag.spriteId === 770);
    const init = transpileAvm1(initAction.bytecode, new DiagnosticsCollector());
    const DataObject = runInNewContext(`
      ${AVM1_RUNTIME_STUB}
      (function () { ${init} }).call(root);
      globals.DataObject;
    `);
    expect(typeof DataObject).toBe('function');

    const object = new DataObject();
    let attempts = 0;
    let result = -1;
    object.Get = () => { attempts++; return result; };
    expect(object.mSet(2382752)).toBeUndefined();
    expect(attempts).toBe(1);

    attempts = 0;
    result = 2382752;
    expect(object.mSet(2382752)).toBeUndefined();
    expect(attempts).toBe(10);
  });

  it('keeps URL/ad initialization after the actual loop exits', async () => {
    const diagnostics = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/bubble-tanks-2.swf'));
    const { doc } = await parse(bytes, diagnostics);
    const { tags } = decode(doc, diagnostics);
    let frameIndex = 0;
    const frameZeroActions = [];
    for (const tag of tags) {
      if (tag.type === 'DoAction' && frameIndex === 0) frameZeroActions.push(tag);
      if (tag.type === 'ShowFrame') frameIndex++;
    }
    const sourceAction = frameZeroActions.find((tag) => tag.bytecode.length === 6222);
    expect(sourceAction).toBeTruthy();

    const source = transpileAvm1(sourceAction.bytecode, diagnostics);
    expect(source).toContain('ecArray');
    expect(source).toContain('adArray');
    expect(() => acorn.parse(source, { ecmaVersion: 2022 })).not.toThrow();

    const adArrayLoops = [];
    visit(acorn.parse(source, { ecmaVersion: 2022 }), [], (node, ancestors) => {
      if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || node.id.name !== 'adArray') return;
      adArrayLoops.push(ancestors.filter((ancestor) => ancestor.type === 'WhileStatement'));
    });
    expect(adArrayLoops).toHaveLength(1);
    expect(adArrayLoops[0]).toEqual([]);
  });

  it('routes the authored playButton_mc release to ClickPlay on the canvas path', async () => {
    const diagnostics = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/bubble-tanks-2.swf'));
    const { doc } = await parse(bytes, diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const displayList = buildDisplayList(tags, symbolTable, diagnostics);
    const buttonPlace = displayList.frames[0].places.find((place) => place.name === 'playButton_mc');
    expect(buttonPlace).toMatchObject({ characterId: 316, name: 'playButton_mc' });
    expect(displayList.characters[String(buttonPlace.characterId)].type).toBe('sprite');

    const actionscript = transpileActionScript(tags, diagnostics);
    expect(actionscript.avm1Scripts.some((script) =>
      script.spriteId == null && script.frameIndex === 0 && script.jsSource.includes('this.ClickPlay = ClickPlay')
    )).toBe(true);
    const timeline = generateTimelineEngine(displayList, {
      frameRate: doc.header.frameRate, frameCount: doc.header.frameCount,
      stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain("!nest && rootHost && typeof rootHost.ClickPlay === 'function' && /play|start/i.test(name)");
    expect(timeline).toContain("eventName === 'release' && host && typeof host.ClickPlay === 'function'");
    expect(timeline).toContain("name === 'playButton_mc'");
  });
});
