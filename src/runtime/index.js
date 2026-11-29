/**
 * @fileoverview Runtime sources inlined into browser bundles.
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createAvm2Runtime } from './avm2-runtime.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Shared SWF player API shim (geom, display, events, media, ui). */
export const SWFLIB_BASE_SOURCE = readFileSync(join(__dirname, 'swflib.js'), 'utf8').trim();
export const SWFLIB_SOURCE = `${SWFLIB_BASE_SOURCE}
globalThis.__swoof_swflib.createAvm2Runtime = ${createAvm2Runtime.toString()};`;

export { AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_STUB } from './avm1-runtime.js';
