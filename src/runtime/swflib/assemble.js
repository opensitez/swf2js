/**
 * Bundle the player modules into the classic script emitted as swflib.js.
 * The browser file has no import statements.
 */
import esbuild from 'esbuild';
import { dirname } from 'path';
import { fileURLToPath } from 'url';

const dir = dirname(fileURLToPath(import.meta.url));

export const SWFLIB_ENTRY = 'builtins.js';

export function assembleSwflibSource() {
  const result = esbuild.buildSync({
    absWorkingDir: dir,
    entryPoints: [SWFLIB_ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    write: false,
    legalComments: 'none',
    banner: {
      js: `/**
 * swoof swflib — shared SWF player.
 * Built from the ES modules in src/runtime/swflib.
 * Loaded before bundle.js:
 *   <script src="swflib.js"></script>
 *   <script src="bundle.js"></script>
 */`,
    },
  });
  return result.outputFiles[0].text;
}
