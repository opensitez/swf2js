/**
 * @fileoverview Runtime sources inlined into browser bundles.
 */

import { createAvm2Runtime } from './avm2-runtime.js';
import { assembleSwflibSource } from './assemble-swooflib.js';

/** Shared SWF player API shim (geom, display, events, media, ui). */
export const SWFLIB_BASE_SOURCE = assembleSwflibSource().trim();
export const SWFLIB_SOURCE = `${SWFLIB_BASE_SOURCE}
globalThis.__swoof_swflib.createAvm2Runtime = ${createAvm2Runtime.toString()};`;

export { AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_STUB } from './avm1-runtime.js';
