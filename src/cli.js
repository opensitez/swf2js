#!/usr/bin/env node
/**
 * swoof — SWF-to-browser transpiler CLI
 * Usage: swoof [options] <file.swf> ...
 */

import { readFileSync } from 'fs';
import { parse } from './parser/swf-parser.js';
import { decode } from './decoder/tag-decoder.js';
import { prettyPrint } from './pretty-printer/pretty-printer.js';
import { transpileActionScript } from './transpiler/actionscript.js';
import { emit, backgroundFromTags } from './emitter/bundle-emitter.js';
import { DiagnosticsCollector } from './util/diagnostics.js';
import { Logger } from './util/logger.js';

const VERSION = '0.1.0';

// --- Argument parsing ---
const args = process.argv.slice(2);

if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`swoof ${VERSION}\n`);
  process.exit(0);
}

const opts = {
  outputDir: process.cwd(),
  verbose: false,
  warnUnknown: false,
  inspect: false,       // --inspect: pretty-print parse output instead of transpiling
  actionscript: false,  // --actionscript: print transpiled ActionScript JS to stdout
  inputFiles: [],
};

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--output-dir' || args[i] === '-o') {
    opts.outputDir = args[++i];
  } else if (args[i] === '--verbose') {
    opts.verbose = true;
  } else if (args[i] === '--warn-unknown') {
    opts.warnUnknown = true;
  } else if (args[i] === '--inspect') {
    opts.inspect = true;
  } else if (args[i] === '--actionscript') {
    opts.actionscript = true;
  } else if (!args[i].startsWith('--')) {
    opts.inputFiles.push(args[i]);
  }
}

if (opts.inputFiles.length === 0) {
  process.stderr.write('swoof: no input files specified\n');
  process.exit(1);
}

const logger = new Logger({ verbose: opts.verbose, warnUnknown: opts.warnUnknown });

// --- Process each file ---
let anyFailed = false;
/** @type {Set<string>} */
const usedBundleNames = new Set();

for (const filePath of opts.inputFiles) {
  try {
    logger.verboseLog(`Processing ${filePath}`);
    const bytes = new Uint8Array(readFileSync(filePath));
    const diag = new DiagnosticsCollector();

    let diagIdx = 0;
    const flushDiags = () => {
      const all = diag.all();
      for (; diagIdx < all.length; diagIdx++) {
        const d = all[diagIdx];
        if (d.level === 'error') logger.error(`${filePath}: ${d.message}`);
        else logger.warn(`${filePath}: ${d.message}`);
      }
    };

    const { doc } = await parse(bytes, diag);
    flushDiags();

    if (diag.hasErrors()) {
      logger.error(`${filePath}: parse failed — skipping`);
      anyFailed = true;
      continue;
    }

    if (opts.inspect) {
      const { symbolTable } = decode(doc, diag);
      flushDiags();
      process.stdout.write(prettyPrint(doc, symbolTable) + '\n');
      logger.verboseLog(`${filePath}: ${doc.tags.length} tags, ${symbolTable.ids().length} characters`);
      continue;
    }

    const { tags, symbolTable } = decode(doc, diag);
    const asResult = transpileActionScript(tags, diag);
    flushDiags();

    if (opts.actionscript) {
      process.stdout.write(asResult.fullJs + '\n');
      if (diag.hasErrors()) anyFailed = true;
      continue;
    }

    // Full pipeline: emit runnable folder <outputDir>/<basename>/
    const result = emit(
      {
        header: doc.header,
        tags,
        symbolTable,
        actionScript: asResult,
        backgroundColor: backgroundFromTags(tags),
      },
      filePath,
      opts.outputDir,
      diag,
      { usedNames: usedBundleNames }
    );
    flushDiags();

    if (diag.hasErrors()) {
      anyFailed = true;
    }

    const lineCount = asResult.fullJs ? asResult.fullJs.split('\n').length : 0;
    logger.info(`${filePath}: → ${result.bundleDir}/`);
    logger.info(
      `  ${doc.tags.length} tags, ${symbolTable.ids().length} characters, ${result.assetCount} assets`
    );
    logger.info(
      `  ActionScript: ${asResult.avm1Scripts.length} AVM1, ${asResult.avm2Blocks.length} AVM2 (${lineCount} lines JS)`
    );

  } catch (err) {
    logger.error(`${filePath}: unrecoverable error — ${err.message}`);
    anyFailed = true;
  }
}

process.exit(anyFailed ? 1 : 0);

function printUsage() {
  process.stdout.write(`
swoof ${VERSION} — SWF-to-browser transpiler

Usage:
  swoof [options] <file.swf> [file.swf ...]

By default each SWF writes a folder named after the file (without .swf):
  swoof game.swf          → ./game/index.html + bundle.js + assets/

Options:
  --output-dir, -o <path>   Parent directory for output folders (default: cwd)
  --inspect                 Pretty-print parse output instead of emitting
  --actionscript            Print transpiled ActionScript JS to stdout
  --verbose                 Print per-tag diagnostics
  --warn-unknown            Print warnings for unrecognized tags/opcodes
  --version, -v             Print version
  --help, -h                Print this help

Examples:
  swoof game.swf
  swoof game.swf -o out/
  swoof game.swf --inspect
  swoof game.swf --actionscript
`.trimStart());
}
