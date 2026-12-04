/**
 * @fileoverview ActionScript 2 compiler: source text → AVM1 bytecode (studiospec/actionscript.md §4).
 */
import { CompileError, parse } from './as2-parser.js';
import { lowerClasses } from './as2-classes.js';
import { generate } from './avm1-codegen.js';

export { CompileError };

/**
 * Compile ActionScript to the bytecode of one action list (ending in ActionEndFlag).
 * Options: `swfVersion` (default 8), `scenes` (scene name → first frame offset).
 * Throws CompileError with `line` and `column`.
 */
export function compileActionScript(source, options = {}) {
  return generate(lowerClasses(parse(source), options.swfVersion ?? 8), options);
}

/** Check source without keeping the result: `null` when it compiles, else `{ message, line, column }`. */
export function checkActionScript(source, options = {}) {
  try {
    compileActionScript(source, options);
    return null;
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    return { message: error.reason, line: error.line ?? null, column: error.column ?? null };
  }
}
