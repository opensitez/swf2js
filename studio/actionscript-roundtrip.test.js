// Imported scripts shown as ActionScript must compile back: decompile → compile → decompile gives
// the same text for every script the decompiler can express (studiospec/actionscript.md, design notes).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileActionScript } from '../swf2js/compiler/index.js';
import { decompileAvm1, DecompileError } from '../swf2js/decompiler/avm1-decompiler.js';
import { convertSwf } from './server/swf-import.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function scriptsOf(file) {
  let count = 0;
  const storeMedia = async (data, { name, type }) => ({
    name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash: String(++count).padStart(64, '0'), bytes: data.length, src: 'a',
  });
  const { project } = await convertSwf(new Uint8Array(await readFile(file)), { name: path.basename(file), storeMedia });
  return project.scripts ?? [];
}

// [file, scripts the decompiler must express at least]
const games = [
  ['demos/neon-grid.swf', 2],
  ['archive/flasharchive/Snake.swf', 17],
  ['archive/flasharchive/Minesweeper.swf', 23],
  ['archive/flasharchive/Pacman.swf', 30],
];

describe('ActionScript round trip of imported scripts', () => {
  for (const [file, minimum] of games) {
    const full = path.join(root, file);
    it(path.basename(file), { skip: !existsSync(full) && 'not in this checkout' }, async () => {
      let expressed = 0;
      for (const script of await scriptsOf(full)) {
        const bytes = new Uint8Array(Buffer.from(script.bytecode, 'base64'));
        let text;
        try {
          text = decompileAvm1(bytes, { swfVersion: script.swfVersion });
        } catch (error) {
          // Bytecode with no ActionScript form stays bytecode; anything else is a bug.
          assert.ok(error instanceof DecompileError, `${script.id}: ${error.stack}`);
          continue;
        }
        const again = decompileAvm1(compileActionScript(text, { swfVersion: script.swfVersion }), { swfVersion: script.swfVersion });
        assert.equal(again, text, `${script.id} is not a fixpoint`);
        expressed++;
      }
      assert.ok(expressed >= minimum, `${expressed} scripts decompiled, expected at least ${minimum}`);
    });
  }
});
