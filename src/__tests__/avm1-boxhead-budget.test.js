import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { parse } from '../parser/swf-parser.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('Boxhead 2 AVM1 execution budget', () => {
  it('stops fallthrough at ActionEnd even when a jump makes a later block reachable', () => {
    const bytecode = Uint8Array.from([
      0x96, 6, 0, 0, 116, 97, 107, 101, 0, // Push "take"
      0x1c, // GetVariable
      0x9d, 2, 0, 1, 0, // If to offset 16
      0x00, // End on the false path
      0x99, 2, 0, 0xfb, 0xff, // Jump back to itself when taken
    ]);
    const script = transpileAvm1(bytecode, new DiagnosticsCollector());
    const run = new Function(`${AVM1_RUNTIME_STUB}\n${script}`);
    expect(() => run.call({ take: false })).not.toThrow();
    expect(() => run.call({ take: true })).toThrow(/AVM1 execution limit exceeded at bytecode offset 0x10/);
  });

  it('evaluates the condition of a branch whose two paths end the bytecode block', () => {
    const bytecode = Uint8Array.from([
      0x96, 6, 0, 0, 116, 97, 107, 101, 0, // Push "take"
      0x1c, // GetVariable
      0x9d, 2, 0, 0, 0, // If to the exact end, also the fallthrough
    ]);
    const script = transpileAvm1(bytecode, new DiagnosticsCollector());
    let reads = 0;
    const run = new Function(`${AVM1_RUNTIME_STUB}\n${script}`);
    run.call({ get take() { reads++; return true; } });
    expect(reads).toBe(1);
  });

  it('keeps all authored DoAction and DoInitAction blocks below the runaway-loop guard', async () => {
    const swf = fs.readFileSync(new URL('../../archive/Swf/boxhead_2play.swf', import.meta.url));
    const { doc } = await parse(new Uint8Array(swf));
    const actionBlocks = [];

    function collect(tags) {
      for (const tag of tags) {
        if (tag.code === TAG.DoAction) actionBlocks.push(tag.data);
        else if (tag.code === TAG.DoInitAction) actionBlocks.push(tag.data.subarray(2));
        else if (tag.code === TAG.DefineSprite) {
          const decoded = decodeTag(tag, doc, new DiagnosticsCollector());
          collect(decoded.tags);
        }
      }
    }

    collect(doc.tags);
    let budgetFailures = 0;
    const previousLog = console.log;
    console.log = () => {};
    try {
      for (const bytecode of actionBlocks) {
        const script = transpileAvm1(bytecode, new DiagnosticsCollector());
        try {
          new Function(`${AVM1_RUNTIME_STUB}\n${script}`).call({ stop() {} });
        } catch (error) {
          if (String(error).includes('AVM1 execution limit exceeded')) budgetFailures++;
        }
      }
    } finally {
      console.log = previousLog;
    }

    expect(actionBlocks.length).toBeGreaterThan(100);
    expect(budgetFailures).toBe(0);
  });
});
