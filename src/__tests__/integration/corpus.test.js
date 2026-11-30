import { describe, it, expect } from 'vitest';
import * as acorn from 'acorn';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { parse } from '../../parser/swf-parser.js';
import { decode } from '../../decoder/tag-decoder.js';
import { transpileActionScript } from '../../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../../util/diagnostics.js';

function collectSwfs(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) files.push(...collectSwfs(p));
    else if (p.endsWith('.swf')) files.push(p);
  }
  return files.sort();
}

const swfFiles = collectSwfs('archive/Swf');

describe('SWF corpus parse, decode, and ActionScript transpilation', () => {
  it.each(swfFiles)('parses, decodes, and emits valid ES2020 ActionScript for %s', async (filePath) => {
    const bytes = new Uint8Array(readFileSync(filePath));
    const diag = new DiagnosticsCollector();

    const { doc } = await parse(bytes, diag);
    expect(doc.header).toBeTruthy();
    expect(doc.tags.length).toBeGreaterThan(0);

    const { tags, symbolTable } = decode(doc, diag);
    expect(tags.length).toBe(doc.tags.length);
    expect(symbolTable.ids().length).toBeGreaterThanOrEqual(0);

    const asResult = transpileActionScript(tags, diag);
    expect(diag.errors()).toHaveLength(0);
    expect(asResult.avm1Scripts.length + asResult.avm2Blocks.length).toBeGreaterThan(0);

    expect(() => acorn.parse(asResult.fullJs, { ecmaVersion: 2020 })).not.toThrow();
  });
});
