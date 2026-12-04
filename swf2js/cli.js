#!/usr/bin/env node
/**
 * swoof — SWF-to-browser transpiler CLI
 * Usage: swf2js [options] <file.swf> ...
 */

import { createHash } from 'node:crypto';
import { externalResourcesMode } from './emitter/external-resources.js';
import { readFileSync, globSync, existsSync, statSync } from 'fs';
import { dirname, resolve, isAbsolute } from 'path';
import { parse } from './parser/swf-parser.js';
import { decode } from './decoder/tag-decoder.js';
import { prettyPrint } from './pretty-printer/pretty-printer.js';
import { transpileActionScript } from './transpiler/actionscript.js';
import { precompileCompanionSwfs, precompileEmbeddedSwfs } from './emitter/embedded-swf.js';
import { emit, backgroundFromTags } from './emitter/bundle-emitter.js';
import { DiagnosticsCollector } from './util/diagnostics.js';
import { Logger } from './util/logger.js';

const VERSION = '0.1.2';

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
  /** @type {string|null} null = place each bundle beside its SWF */
  outputDir: null,
  verbose: false,
  warnUnknown: false,
  inspect: false,       // --inspect: pretty-print parse output instead of transpiling
  swoof: 'file',
  standalone: false,    // --standalone copies the player into each movie folder even in batch runs
  timelineDataMode: 'auto',
  minify: true,         // --readable keeps generated JavaScript unminified
  compactAudio: true,   // --wav-audio writes ADPCM sounds as WAV files
  omitEmbeddedSwfBytes: false,
  companionSwfUrls: [],
  externalResources: 'disallow',
  blankCompanionSwfUrls: [],
  actionscript: false,  // --actionscript: print transpiled ActionScript JS to stdout
  inputPatterns: [],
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
  } else if (args[i] === '--swoof') {
    const mode = args[++i];
    if (mode !== 'file' && mode !== 'split') {
      process.stderr.write('swoof: --swoof requires file or split\n');
      process.exit(1);
    }
    opts.swoof = mode;
  } else if (args[i] === '--pack-timeline') {
    opts.timelineDataMode = 'packed';
  } else if (args[i] === '--plain-timeline') {
    opts.timelineDataMode = 'plain';
  } else if (args[i] === '--standalone') {
    opts.standalone = true;
  } else if (args[i] === '--readable') {
    opts.minify = false;
  } else if (args[i] === '--wav-audio') {
    opts.compactAudio = false;
  } else if (args[i] === '--omit-embedded-swf-bytes') {
    opts.omitEmbeddedSwfBytes = true;
  } else if (args[i] === '--allow-networking' || args[i] === '--external-resources') {
    try { opts.externalResources = externalResourcesMode(args[++i] || ''); }
    catch (error) { process.stderr.write(error.message + '\n'); process.exit(1); }
  } else if (args[i] === '--companion-swf') {
    const url = args[++i];
    if (!url || url.startsWith('--')) {
      process.stderr.write('swoof: --companion-swf requires a package-relative .swf path or <url>=<local-file>\n');
      process.exit(1);
    }
    opts.companionSwfUrls.push(url);
  } else if (args[i] === '--blank-companion-swf') {
    const url = args[++i];
    if (!url || url.startsWith('--')) {
      process.stderr.write('swoof: --blank-companion-swf requires a SWF URL\n');
      process.exit(1);
    }
    opts.blankCompanionSwfUrls.push(url);
  } else if (!args[i].startsWith('--')) {
    opts.inputPatterns.push(args[i]);
  }
}

if (opts.inputPatterns.length === 0) {
  process.stderr.write('swoof: no input files specified\n');
  process.exit(1);
}

const inputFiles = expandInputs(opts.inputPatterns);
if (inputFiles.length === 0) {
  process.stderr.write(`swoof: no files matched: ${opts.inputPatterns.join(' ')}\n`);
  process.exit(1);
}

const logger = new Logger({ verbose: opts.verbose, warnUnknown: opts.warnUnknown });

// Default: bundle folder next to the SWF. -o overrides the parent directory.
const outputParent = filePath => opts.outputDir != null ? opts.outputDir : dirname(resolve(filePath));

// A movie converted on its own keeps its player in its folder. When one run converts several
// movies into the same folder, they share one swoof.js there so the copies cannot drift.
const moviesPerParent = new Map();
for (const filePath of inputFiles) {
  const parent = resolve(outputParent(filePath));
  moviesPerParent.set(parent, (moviesPerParent.get(parent) ?? 0) + 1);
}
const sharesPlayer = filePath => !opts.standalone && moviesPerParent.get(resolve(outputParent(filePath))) > 1;

// --- Process each file ---
let anyFailed = false;
/** @type {Set<string>} */
const usedBundleNames = new Set();

for (const filePath of inputFiles) {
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
    const asResult = transpileActionScript(tags, diag, {
      sharedAvm1Runtime: !opts.actionscript,
      sharedAvm2Runtime: !opts.actionscript,
      swfVersion: doc.header.version,
    });
    flushDiags();

    if (opts.actionscript) {
      process.stdout.write(asResult.fullJs + '\n');
      if (diag.hasErrors()) anyFailed = true;
      continue;
    }

    const outParent = outputParent(filePath);

    const embeddedSwfs = await precompileEmbeddedSwfs(symbolTable, diag);
    const companionSwfs = await precompileCompanionSwfs(filePath, opts.companionSwfUrls, diag,
      { tags, actionScript: asResult, embeddedSwfs }, opts.blankCompanionSwfUrls);
    const result = emit(
      {
        header: doc.header,
        tags,
        symbolTable,
        actionScript: asResult,
        embeddedSwfs,
        companionSwfs,
        backgroundColor: backgroundFromTags(tags),
      },
      filePath,
      outParent,
      diag,
      { movieSaveId: createHash('sha256').update(bytes).digest('hex'), usedNames: usedBundleNames, externalResources: opts.externalResources, externalTimelineData: true, timelineDataMode: opts.timelineDataMode,
        omitEmbeddedSwfBytes: opts.omitEmbeddedSwfBytes, swoof: opts.swoof, sharedPlayer: sharesPlayer(filePath), minify: opts.minify, compactAudio: opts.compactAudio }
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

/**
 * Expand CLI inputs: literal paths plus glob patterns (e.g. archive/Swf/*.swf).
 * Shell may already expand globs; we still expand so quoted patterns work.
 * @param {string[]} patterns
 * @returns {string[]}
 */
function expandInputs(patterns) {
  /** @type {string[]} */
  const out = [];
  for (const pattern of patterns) {
    if (!/[*?[{]/.test(pattern)) {
      out.push(pattern);
      continue;
    }
    let matches = [];
    try {
      matches = globSync(pattern, { windowsPathsNoEscape: true });
    } catch {
      matches = [];
    }
    // Also try cwd-relative if pattern was absolute-looking miss
    if (matches.length === 0 && !isAbsolute(pattern)) {
      try {
        matches = globSync(pattern, { cwd: process.cwd(), windowsPathsNoEscape: true });
      } catch {
        matches = [];
      }
    }
    for (const m of matches) {
      try {
        if (existsSync(m) && statSync(m).isFile()) out.push(m);
      } catch {
        /* skip */
      }
    }
  }
  // De-dupe while preserving order (shell + our expand can overlap)
  return [...new Set(out)];
}

function printUsage() {
  process.stdout.write(`
swoof ${VERSION} — SWF-to-browser transpiler

Usage:
  swf2js [options] <file.swf> [file.swf ...]
  swf2js [options] <glob>            e.g. archive/Swf/*.swf

By default each SWF writes a folder next to that file (same directory). A single movie keeps
the player (swoof.js) in its own folder. When one run converts several movies into the same
folder, they share one swoof.js written beside the movie folders:
  swf2js demos/neon-grid.swf → demos/neon-grid/{index.html, swoof.js, movie-data.js, bundle.js, assets/}
  swf2js archive/Swf/*.swf   → archive/Swf/swoof.js + archive/Swf/<name>/ for each match

Options:
  --output-dir, -o <path>   Parent directory for output folders (default: beside each SWF)
  --swoof file|split        Player as one swoof.js (default) or modules in swoof/
  --standalone              Copy the player into each movie folder even when converting
                            several movies into one folder
  --inspect                 Pretty-print parse output instead of emitting
  --actionscript            Print transpiled ActionScript JS to stdout
  --pack-timeline           Pack movie data even for small movies (default: auto from 512 KiB)
  --plain-timeline          Write readable movie data for inspection or older browsers
  --readable                Keep generated JavaScript unminified, for debugging
  --wav-audio               Write ADPCM sounds as WAV files instead of decoding them at load
  --omit-embedded-swf-bytes Keep compiled child movies and omit their original ByteArray data
  --allow-networking <mode>  External HTTP(S) requests: disallow (default), prompt at startup, or allow
  --external-resources <mode>  Alias for --allow-networking
  --companion-swf <path>    Explicitly compile a package-relative SWF (repeatable)
  --companion-swf <url>=<file>
                           Map a SWF URL to a local SWF or JavaScript movie factory
  --blank-companion-swf <url>
                           Map a SWF URL to an empty compiled clip
  --verbose                 Print per-tag diagnostics
  --warn-unknown            Print warnings for unrecognized tags/opcodes
  --version, -v             Print version
  --help, -h                Print this help

Examples:
  swf2js demos/neon-grid.swf
  swf2js demos/*.swf -o out/
  swf2js demos/neon-grid.swf --inspect
  swf2js demos/neon-grid.swf --actionscript

Demo files are available in the source checkout and are not included in the npm package.
`.trimStart());
}
