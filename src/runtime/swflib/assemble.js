/**
 * Assemble the shared player from ordered source slices.
 *
 * The slices are one function, not modules. They share the same scope and
 * run in this order. Concatenation is the classic script emitted as swflib.js.
 */
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const dir = dirname(fileURLToPath(import.meta.url));

export const SWFLIB_PARTS = [
  '00-preamble.js',
  'geom.js',
  'events.js',
  'display.js',
  'graphics.js',
  'text.js',
  'text-field.js',
  'loader.js',
  'bitmap.js',
  'sound.js',
  'filters.js',
  'stage.js',
  'projection.js',
  'input.js',
  'render.js',
  'text-paint.js',
  'system.js',
  'bytearray.js',
  'xml.js',
  'dictionary.js',
  'context-menu.js',
  'builtins.js',
];

function readPart(name) {
  const text = readFileSync(join(dir, name), 'utf8');
  if (!text.endsWith('\n')) throw new Error(`swflib part ${name} must end with a newline`);
  return text.slice(0, -1);
}

export function assembleSwflibSource() {
  return `${SWFLIB_PARTS.map(readPart).join('\n')}\n`;
}
