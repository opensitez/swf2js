/**
 * Bundle the player modules into the classic script emitted as swoof.js.
 * The browser file has no import statements.
 */
import esbuild from 'esbuild';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

// The runtime modules live in swooflib/ at the repository root, shared with Studio.
const dir = join(dirname(fileURLToPath(import.meta.url)), '../../swooflib');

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
 * Built from the ES modules in swooflib/.
 * Loaded before bundle.js:
 *   <script src="swoof.js"></script>
 *   <script src="bundle.js"></script>
 */`,
    },
  });
  return result.outputFiles[0].text;
}
