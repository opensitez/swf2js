/**
 * @fileoverview Runtime sources inlined into browser bundles.
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Shared SWF player API shim (geom, display, events, media, ui). */
export const SWFLIB_SOURCE = readFileSync(join(__dirname, 'swflib.js'), 'utf8').trim();
