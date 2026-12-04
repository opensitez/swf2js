# Design Document: SWF-to-Browser Transpiler (swoof)

## Overview

swoof is a SWF-to-browser transpiler. It reads compiled `.swf` binary files and emits self-contained HTML5 + ES2020 JavaScript bundles that run in any modern browser with no Flash plugin or runtime dependency.

The core approach is **static transpilation**: the tool parses SWF structure and bytecode once at build time and emits JavaScript that the browser executes directly. No Flash interpreter is shipped to the browser. This keeps output bundles lean and predictable, at the cost of needing to handle every SWF construct at transpile time.

The project is plain JavaScript (ES modules, `"type":"module"`). There is no TypeScript and no build step for the CLI. esbuild is used only to assemble swflib — the browser-side Flash API shim — into `swoof.js`.

Both ActionScript 2 (AVM1, SWF versions 1–8) and ActionScript 3 (AVM2, SWF versions 9+) are in scope. The binary name is `swf2js` (`package.json` → `bin.swf2js = swf2js/cli.js`).

---

## Architecture

The pipeline has five sequential stages. Each stage communicates through typed in-memory data structures; no stage writes intermediate files (except the Emit stage, which writes the final bundle).

```mermaid
flowchart LR
    SWF([".swf file"]) --> P["Parse\n(swf-parser.js)"]
    P -->|SwfDocument| D["Decode\n(tag-decoder.js)"]
    D -->|typed tags\n+ SymbolTable| T["Transpile\n(actionscript.js\ntimeline/\ncfg-structurer.js)"]
    T -->|CompiledActionScript\n+ timeline frames| A["Assemble\n(swflib/assemble.js\nvia esbuild)"]
    A -->|swoof.js IIFE| E["Emit\n(bundle-emitter.js)"]
    E --> Bundle(["index.html\nswoof.js\nbundle.js\nassets/"])
```

| Stage | Input | Output | Key concern |
|-------|-------|--------|-------------|
| **Parse** | Raw bytes | `SwfDocument` (header + ordered `RawTag[]`) | Binary framing, compression (FWS/CWS/ZWS), tag boundaries |
| **Decode** | `SwfDocument` | typed `Tag[]` + `SymbolTable` | Type-safe tag structs, character registration, shape/button decode |
| **Transpile** | Typed tags + `SymbolTable` | `CompiledActionScript` + serialized timeline data | AVM1/AVM2 semantics → ES2020, timeline frame/character tables |
| **Assemble** | `swooflib/` ES modules | `swoof.js` IIFE | esbuild bundles Flash API shim for the browser |
| **Emit** | All transpiler outputs | `index.html`, `swoof.js`, `bundle.js`, `assets/` | Bundle assembly, asset encoding, HTML boilerplate |

The CLI (`swf2js/cli.js`) orchestrates the pipeline for each input file and owns error collection and exit-code logic.

---

## Components and Interfaces

### Module layout

```
swf2js/
  cli.js                          # Entry point, argument parsing, pipeline orchestration
  parser/
    bit-reader.js                 # BitReader: readUB/SB/FB, RECT, Matrix, RGB/RGBA
    decompressor.js               # FWS passthrough / CWS (zlib) / ZWS (lzma-js)
    swf-parser.js                 # parse(bytes) → { doc, diagnostics }
  decoder/
    tag-types.js                  # TAG constants, JSDoc typedefs for all tag shapes
    tag-decoder.js                # decode(doc, diag) → { tags, symbolTable }
    symbol-table.js               # SymbolTable class (Map<id, DecodedCharacter>)
    shape-decoder.js              # decodeShape(), decodeMorphShape() — full shape record parser
    button-decoder.js             # decodeButton() — DefineButton 1–2, hit areas, state records
  transpiler/
    actionscript.js               # transpileActionScript(tags, diag) coordinator
    cfg-structurer.js             # structureCFG(blocks) → ES2020 (if/while/switch; fallback: switch(_pc))
    avm1/
      avm1-opcodes.js             # OP constants, HAS_LENGTH set
      avm1-ir.js                  # BasicBlock typedef, DF2 flags, register preload helpers, IR expr tags
      avm1-transpiler.js          # Pass 1: bytecode → BasicBlock list + transpileAvm1WithMeta()
      avm1-rewrite.js             # Pass 2: scope chain, prototype-to-class lifting, _root threading
    avm2/
      abc-reader.js               # AbcReader: full ABC constant pool, methods, classes, bodies
      avm2-transpiler.js          # transpileAvm2(abcData, diag) → ES6 class declarations
    timeline/
      display-list.js             # buildDisplayList(), buildSymbolClasses(), buildExportAssets()
      timeline-codegen.js         # generateTimelineEngine(), serializeTimelineData(), hit-test, stroke, morph
  emitter/
    asset-encoder.js              # JPEG fix, PNG from RGBA, sound segments, base64/data-URI
    font-encoder.js               # SWF glyph paths → WOFF/TTF bytes for FontFace
    movie-data-codec.js           # encodeMovieDataScript(), openPackedMovieData()
    embedded-swf.js               # embeddedSwfFactorySource(), companionSwfKey()
    bundle-emitter.js             # emit() → index.html + movie-data.js + bundle.js + assets/ + swoof.js (or shared ../swoof.js)
  runtime/
    index.js                      # Re-exports SWFLIB_SOURCE, AVM1_*/AVM2_* stubs/bootstraps
    avm1-runtime.js               # AVM1_RUNTIME_STUB/BOOTSTRAP/FACTORY_SOURCE, clip event map
    avm2-runtime.js               # AVM2_RUNTIME_STUB/BOOTSTRAP, createAvm2Runtime()
    movie-runtime.js              # installMovieRuntime(): asset loading, mountMovie(), scene anchors
    embedded-movie-runtime.js     # createEmbeddedMovieRuntime()
    assemble-swooflib.js          # assembleSwflibSource() — esbuild IIFE of ../../swooflib → swoof.js
  ../swooflib/                    # (repository root) player modules, shared with Studio
      builtins.js                 # Entry point: imports all modules, exports asPackages + builtins
      flash.js                    # flashPackageTree() — full flash.* package tree wired to globalThis
      display.js                  # DisplayObject, DisplayObjectContainer, InteractiveObject
      graphics.js                 # Graphics, Shape, Sprite, GraphicsPathCommand/Winding
      bitmap.js                   # Bitmap, BitmapData, BitmapDataChannel
      bitmap-image.js             # BitmapImage (internal canvas helper)
      loader.js                   # Loader, LoaderInfo, MovieClip, SimpleButton, Scene, FrameLabel
      events.js                   # EventDispatcher, Event + 15 event subclasses, Timer, rootTimers
      geom.js                     # Matrix, Point, Rectangle, ColorTransform, Transform, Vector3D
      matrix3d.js                 # Matrix3D, PerspectiveProjection helpers
      filters.js                  # 9 filter types + BitmapFilter base, BitmapFilterQuality/Type
      sound.js                    # Sound, SoundChannel, SoundMixer, SoundTransform, ID3Info
      text-field.js               # TextField, TextLineMetrics
      text.js                     # Font, TextFormat, StyleSheet, textEngine (flash text engine)
      text-paint.js               # Canvas text measurement + painting helpers
      glyph-metrics.js            # defineTextAdvancePixels, fontOutlineScale
      system.js                   # Capabilities, System, Security, ExternalInterface, URLLoader,
                                  #   SharedObject, LocalConnection, Socket, getDefinitionByName, etc.
      bytearray.js                # ByteArray, Endian, FlashProxy
      dictionary.js               # Dictionary
      context-menu.js             # ContextMenu, ContextMenuItem, As2Color
      stage.js                    # StageClass, Key, Keyboard, Mouse, MouseCursorData
      stage-ref.js                # stage singleton access
      host.js                     # global = globalThis
      input.js                    # pointer/keyboard input routing
      pointer-bridge.js           # unified mouse/touch event bridge
      sprite-drag.js              # startDrag/stopDrag implementation
      cursor-flag.js              # cursor style management
      render.js                   # Canvas 2D renderer: shapes, gradients, filters, masks, transforms
      transform.js                # Transform class (wraps Matrix/ColorTransform on a DisplayObject)
      inherit.js                  # prototype chain helpers for AVM1 class system
      marks.js                    # WeakSet/WeakMap marks for internal type discrimination
      xml.js                      # XML, XMLList, XMLDocument (E4X)
      projection.js               # PerspectiveProjection
  model/
    swf-document.js               # SwfDocument, SwfHeader, RawTag, Rect, Matrix, ColorTransform (JSDoc)
    transpile-result.js           # TranspileResult, AssetEntry, Diagnostic (JSDoc)
  pretty-printer/
    pretty-printer.js             # prettyPrint(doc, symbolTable): string
  util/
    diagnostics.js                # DiagnosticsCollector (warn/error/all/hasErrors)
    logger.js                     # Logger (--verbose/--warn-unknown gating)
  __tests__/
    integration/
      corpus.test.js              # Runs full pipeline against /Users/youness/swoof/Swf/ corpus
```

### Key interfaces

All types are JSDoc-annotated plain JavaScript. There is no TypeScript compilation step.

```javascript
// parser output — swf2js/model/swf-document.js
/**
 * @typedef {Object} SwfDocument
 * @property {SwfHeader} header
 * @property {RawTag[]} tags
 */

/**
 * @typedef {Object} SwfHeader
 * @property {"FWS"|"CWS"|"ZWS"} signature
 * @property {number} version
 * @property {number} fileLength
 * @property {Rect} frameSize
 * @property {number} frameRate   // 8.8 fixed-point decoded to fps
 * @property {number} frameCount
 */

/**
 * @typedef {Object} RawTag
 * @property {number} code
 * @property {number} length
 * @property {Uint8Array} data
 * @property {number} offset    // byte offset in decompressed body
 */

// decode output — swf2js/decoder/symbol-table.js
class SymbolTable {
  get(id)             // → DecodedCharacter | undefined
  set(id, char)       // void
  ids()               // → number[]
}

// actionscript coordinator output — swf2js/transpiler/actionscript.js
/**
 * @typedef {Object} CompiledActionScript
 * @property {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} avm1Scripts
 * @property {Array<{ name: string, flags: number, jsSource: string }>} avm2Blocks
 * @property {string[]} jsFragments
 * @property {string} fullJs
 * @property {Map<number, string[]>} legacyButtonScripts
 * @property {boolean} needsSwflib
 */

// diagnostics — swf2js/util/diagnostics.js
/**
 * @typedef {Object} Diagnostic
 * @property {"warning"|"error"} level
 * @property {"parse"|"decode"|"transpile"|"emit"} stage
 * @property {string} message
 * @property {Record<string, unknown>} [context]
 */
class DiagnosticsCollector {
  warn(message, stage, context)
  error(message, stage, context)
  all()         // → Diagnostic[]
  hasErrors()   // → boolean
}
```

### AVM1 transpilation — 3-pass design

AVM1 bytecode is converted to JavaScript in three passes:

1. **Pass 1 — `avm1-transpiler.js`**: Decodes the bytecode stream into a list of `BasicBlock` objects. Each block holds a list of statement strings (`stmts`) and a branch terminator (`term`). The terminator encodes the block's exit edges: `fallthrough`, `jump`, `branch`, `switch`, `return`, or `throw`. Register model: each `DefineFunction2` register array maps to a JavaScript local array of the same declared length.

2. **Pass 2 — `avm1-rewrite.js`**: IR rewrite pass. Simplifies scope-chain lookups, lifts prototype-assignment patterns to ES6-style class declarations, and threads `_root` / `_level0` references through the emitted code.

3. **Pass 3 — `cfg-structurer.js`**: Shared with AVM2. Converts the `BasicBlock` list (CFG) to structured ES2020 control flow: `if`/`else`, `while`, `do`-`while`, and `switch`. Falls back to a `switch(_pc)` dispatcher only for irreducible subgraphs. Dominators, post-dominators, natural loop detection, and forward-reachability sets are computed iteratively over the reachable blocks.

### AVM2 transpilation

`avm2-transpiler.js` reads AVM2/ABC bytecode via `abc-reader.js` and emits ES6 class declarations. The AVM2 runtime (`avm2-runtime.js`) handles at browser runtime: class system wiring, multiname resolution (namespace-aware, with namespace-qualifier warnings when disambiguation is needed), protected/internal/public access modifiers, E4X XML operations, ByteArray domain memory (`li8`/`si8`/etc.), and `applytype` (Vector.\<T\>). The `cfg-structurer.js` pass is reused for AVM2 method bodies.

### Rendering target

The rendering target is **Canvas 2D only** — there is no WebGL path. `swflib/render.js` is the unified Canvas 2D renderer. It handles: shape fills and strokes (all SWF fill/line styles), all gradient types (linear, radial, focal), bitmap fills, morph shape interpolation, color transforms (multiplicative and additive components), masks (clip depth), all nine filter types (via ImageData manipulation or CSS filter compositing), and 2D/3D transform matrices.

### CLI interface

```
bin name: swf2js   (package.json → "bin": { "swf2js": "swf2js/cli.js" })

Options:
  <file.swf> ...            One or more input SWF paths (glob patterns supported)
  --output-dir <path>       Output directory (default: alongside each input SWF)
  --verbose                 Print per-tag and per-opcode diagnostics to stdout
  --warn-unknown            Print warnings for unrecognized tags/opcodes to stderr
  --inspect                 Pretty-print parse output instead of transpiling
  --actionscript            Print transpiled ActionScript JS to stdout
  --swoof file|split        Bundle layout: single swoof.js (default) or split ES modules
  --standalone              Copy swoof.js into each movie folder even in batch runs (default: batch runs share one)
  --pack-timeline           Force gzip-packed movie-data.js
  --plain-timeline          Force plain JSON movie-data.js
  --readable                Unminified output
  --wav-audio               WAV instead of compact ADPCM / MP3 audio
  --omit-embedded-swf-bytes Strip SWF bytes from binary-data.js
  --companion-swf <url>     Register a package-relative companion SWF
  --blank-companion-swf <u> Register a blank stub for a companion SWF URL
  --version / -v            Print version and exit
  --help / -h               Print usage and exit
```

```javascript
// CLI options object
{
  outputDir: string | null,       // null = place bundle beside each input SWF
  verbose: boolean,
  warnUnknown: boolean,
  inspect: boolean,
  swoof: 'file' | 'split',
  timelineDataMode: 'plain' | 'auto' | 'packed',
  omitEmbeddedSwfBytes: boolean,
  companionSwfUrls: string[],
  blankCompanionSwfUrls: string[],
  actionscript: boolean,
  inputPatterns: string[],
}
```

### Output file layout and naming convention

For each input file `<name>.swf`:

```
<outputDir>/<name>/index.html
<outputDir>/<name>/swoof.js       — assembled swflib IIFE
<outputDir>/<name>/bundle.js      — SWF-specific: timeline data + ActionScript + asset refs + installer
<outputDir>/<name>/assets/        — bitmap PNG/JPEG, audio MP3, font JS, embedded-SWF factory scripts
```

When two input files share the same basename (e.g. `foo/game.swf` and `bar/game.swf`), subsequent collisions are written to `<outputDir>/game_2/`, `game_3/`, etc., in command-line order. This is tracked per CLI invocation via a `usedNames` Set in `bundle-emitter.js`.

The `--swoof split` mode replaces the single `swoof.js` with a `swoof/` directory of ES modules loaded via `<script type="module" src="swoof/boot.js">`.

### swflib assembly

`swf2js/runtime/assemble-swooflib.js` runs esbuild synchronously during the Emit stage. It bundles `swooflib/builtins.js` and all its ES module imports into a single browser IIFE (`format: 'iife'`, `target: 'es2020'`). The resulting source string is written as `swoof.js` beside `index.html` for a single movie. When one run converts several movies into the same folder, it is written once in that folder and shared (`--standalone` keeps a copy per movie). All `flash.*` package names are installed on `globalThis` by `swooflib/flash.js` at load time.

### bundle.js structure

`bundle.js` is generated by `bundle-emitter.js` and contains four sections:

1. **Movie descriptor** — JSON object with stage dimensions, frame rate, background color, asset manifest, symbol classes, and export assets, passed to `mountMovie()`.
2. **Timeline data** — either inlined as `timelineData: { frames: ..., characters: ..., frameCount: ..., scenes: ... }` or, for CLI output, kept in `movie-data.js` together with the movie descriptor (plain JSON or gzip-packed base64 with deflated geometry pieces, decoded by `openPackedMovieData()`).
3. **ActionScript** — transpiled AVM1 function registrations and/or AVM2 ES6 class declarations, preceded by the appropriate AVM1/AVM2 runtime bootstrap stubs.
4. **Movie installer** — a `mountMovie(movie, installScripts)` call that wires everything to the swflib runtime.

> **Planned replacement:** [compact-bundle-format](../compact-bundle-format/design.md) replaces `bundle.js` and `timeline-data.js` with a manifest plus content-addressed chunks. It stores each definition once, encodes geometry as path streams, and loads chunks on demand. Large movies currently exceed browser limits: shapes expand about 10× into JSON, and clip handlers are emitted once per placement.

---

## Data Models

### SWF document model

Defined in `swf2js/model/swf-document.js` as JSDoc typedefs:

```javascript
/**
 * @typedef {Object} Rect
 * @property {number} xMin  // in twips (1/20 px)
 * @property {number} xMax
 * @property {number} yMin
 * @property {number} yMax
 */

/**
 * @typedef {Object} Matrix
 * @property {number} a
 * @property {number} b
 * @property {number} c
 * @property {number} d
 * @property {number} tx
 * @property {number} ty
 */

/**
 * @typedef {Object} ColorTransform
 * @property {number} rMult
 * @property {number} gMult
 * @property {number} bMult
 * @property {number} aMult
 * @property {number} rAdd
 * @property {number} gAdd
 * @property {number} bAdd
 * @property {number} aAdd
 */
```

### Timeline model

The display list compiler (`timeline/display-list.js`) produces the data passed to `serializeTimelineData()`. The timeline is an array of frame summaries, each with placed objects and registered scripts. The serialized form is a JSON object with `frames`, `characters`, `frameCount`, and `scenes` fields.

```javascript
// frame summary (internal, pre-serialization)
{
  label?: string,
  namedAnchors?: string[],
  places: Array<{
    depth: number,
    characterId?: number,   // absent = modify mode
    matrix?: Matrix,
    colorTransform?: ColorTransform,
    name?: string,
  }>,
  removes: number[],        // depths to remove
  sounds: Array<{ soundId: number, loops: number, ... }>,
}

// character summary
{
  type: 'sprite' | 'button' | 'edit' | ...,
  frames?: FrameSummary[],
  buttonStates?: Record<string, PlacementRecord[]>,
  hasStream?: boolean,
  outlineFontId?: number,
}
```

Scene navigation uses named URL hash anchors. The `movie-runtime.js` reads `namedAnchors` from frame summaries, publishes them to `window.location.hash` on enter, and jumps to the matching frame on page load.

### AVM1 IR

Pass 1 of the AVM1 transpiler produces a `BasicBlock` list. Each block has:

```javascript
/**
 * @typedef {Object} BasicBlock
 * @property {number} id              — start byte offset (PC)
 * @property {string[]} stmts         — emitted JS statement strings
 * @property {"fallthrough"|"jump"|"branch"|"switch"|"return"|"throw"} term
 * @property {number|null} [next]     — target PC for fallthrough or jump
 * @property {string} [cond]          — condition JS expression for branch
 * @property {number|null} [trueTarget]
 * @property {number|null} [falseTarget]
 * @property {string} [switchExpr]
 * @property {number|null} [switchDefault]
 * @property {Array<{ values: number[], target: number }>} [switchCases]
 */
```

The `DF2` flags (from `avm1-ir.js`) control register preloading for `DefineFunction2`: `PRELOAD_THIS` (0x01), `PRELOAD_ARGUMENTS` (0x04), `PRELOAD_SUPER` (0x10), `PRELOAD_ROOT` (0x40), `PRELOAD_PARENT` (0x80), `PRELOAD_GLOBAL` (0x100). `materializePreloadAliases()` converts these into local variable preambles so that `StoreRegister` on a preloaded slot is valid JS.

### AVM2 IR

`abc-reader.js` parses the full ABC constant pool (integers, uints, doubles, strings, namespaces, namespace sets, multinames) and each method body into an instruction stream. `avm2-transpiler.js` performs a reachability traversal over the instruction stream (so control-flow obfuscation and opaque predicates do not desync decoding), then passes the resulting `BasicBlock` list to `cfg-structurer.js`.

### Codec-handler registry

```javascript
// swooflib/sound.js
class SoundMixer {
  static registerCodec(codecId, handler)   // handler: (Uint8Array) → Promise<AudioBuffer>
  static lookupCodec(codecId)              // → handler | undefined
}
```

Built-in codec IDs: 0 = PCM, 1 = ADPCM, 2 = MP3, 6 = Nellymoser, 11 = Speex. The built-in `Sound_Player` registers codec handlers at startup as follows: MP3 (codec 2) is handled natively via the Web Audio API; ADPCM (codec 1) and PCM (codec 0) are decoded to WAV by the Asset_Encoder at build time; Nellymoser (codec 6, formats 4–6) and Speex (codec 11) are decoded to WAV at build time WHEN FFmpeg is available on the export machine, and fall back to a silent WAV substitute with a structured build-time warning when FFmpeg is absent.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Tag decoding registers all character IDs

*For any* `SwfDocument` whose tag list contains a set of Define\* tags with character IDs C, decoding that document SHALL register exactly the IDs in C in the `SymbolTable` — no more, no fewer.

**Validates: Requirements 2.1**

---

### Property 2: AVM1 register count preservation

*For any* AVM1 `DefineFunction2` bytecode record that declares N registers, the transpiled JavaScript function body SHALL contain a local array declaration of length N.

**Validates: Requirements 4.4**

---

### Property 3: AVM1 behavioral equivalence

*For any* AVM1 function with pure-function semantics (no display-list side effects, no I/O) and any valid input vector for that function, the transpiled JavaScript function SHALL return a value equivalent to the value returned by a reference AVM1 interpreter given the same inputs.

**Validates: Requirements 4.7**

---

### Property 4: AVM2 multiname local-name preservation

*For any* AVM2 multiname record, the JavaScript property-access expression emitted by `avm2-transpiler.js` SHALL contain the local-name component of that multiname as a property identifier.

**Validates: Requirements 5.4**

---

### Property 5: AVM2 class hierarchy mapping

*For any* AVM2 class definition that declares a superclass, the emitted ES2020 class declaration SHALL use the `extends` keyword with the superclass name, and all instance methods of the AVM2 class SHALL appear as methods on the emitted ES2020 class.

**Validates: Requirements 5.5**

---

### Property 6: AVM2 behavioral equivalence

*For any* AVM2 method with pure-function semantics (no I/O, no display-list side effects) and any valid input vector, the transpiled JavaScript function SHALL return a value equivalent to the value returned by a reference AVM2 interpreter given the same inputs.

**Validates: Requirements 5.7**

---

### Property 7: Codec-handler round-trip

*For any* codec identifier `id` and any `CodecHandler` function `h`, registering `h` for `id` via `SoundMixer.registerCodec(id, h)` and then calling `SoundMixer.lookupCodec(id)` SHALL return `h`.

**Validates: Requirements 9.6**

---

### Property 8: Emitted bundle is syntactically valid ES2020

*For any* SWF binary that completes transpilation without an unrecoverable error, the JavaScript emitted in `bundle.js` SHALL parse without syntax errors under an ES2020-compliant JavaScript parser.

**Validates: Requirements 11.8**

---

### Property 9: swflib installs full flash package tree on globalThis

*For any* assembled `swoof.js` loaded in a browser-like environment, `globalThis.flash.display.MovieClip` SHALL be a constructor function, and the complete `flash.*` package tree installed by `swflib/flash.js` SHALL be accessible as properties of `globalThis.flash`.

**Validates: Requirements 13.1, 13.2, 13.3**

---

### Property 10: Timeline data round-trip

*For any* decoded SWF, serializing the display list to the timeline data format via `serializeTimelineData()` and then deserializing it SHALL produce a `frames` array of the same length as the SWF header `frameCount`, with the same set of character IDs placed in each frame.

**Validates: Requirements 6.2, 6.9**

---

## Error Handling

### Parse stage

- **Compression failure** (corrupt zlib/LZMA body): emit a top-level `error` diagnostic, abort parsing, return an empty `SwfDocument` with the error attached.
- **Tag boundary overrun** (tag length exceeds remaining bytes): record a `warning`-level diagnostic with the tag offset, skip the offending tag, continue parsing subsequent tags.
- **Out-of-range SWF version**: emit a `warning`-level diagnostic, continue parsing.
- **Unknown signature bytes**: emit an `error`-level diagnostic, abort.

### Decode stage

- **Unknown tag code**: wrap raw bytes in an `UnknownTag` record, emit a `warning` (gated on `--warn-unknown`).
- **Tag data underrun** (declared fields exceed tag byte length): emit an `error` diagnostic for that tag, store a partial decode, continue.

### Transpile stage

- **Unsupported AVM1 opcode**: emit a JS `throw new Error("Unsupported AVM1 opcode 0x<XX>")` at the opcode site, emit a `warning` diagnostic.
- **Unsupported AVM2 instruction**: emit a JS `throw new Error("Unsupported AVM2 instruction <name>")` at the instruction site, emit a `warning` diagnostic.
- **Unsupported audio codec** (ADPCM, PCM, Nellymoser, Speex): substitute a silent asset, emit a structured `warning` naming the codec identifier and character ID.
- **Missing character reference**: if a PlaceObject references a character ID not in the SymbolTable, emit a `warning` and skip the placement.

### Emit stage

- **Asset encoding failure** (e.g., base64 conversion error or corrupt bitmap): emit an `error` diagnostic, substitute an empty asset reference, continue.
- **Font packaging failure**: emit a `warning` diagnostic naming the character ID, skip the font asset, continue.
- **Video character**: emit a `<!-- video character <id>: playback not supported -->` placeholder comment in the bundle; `VideoStreamCharacter` is decoded and stored but not rendered.

### Implementation status by subsystem

The following subsystems are partially implemented in the current version. These are known gaps tracked as remaining tasks, not defects.

| Subsystem | Status | Known gaps |
|---|---|---|
| Shape rendering | Partial | Exact filter bounds, nested bitmap-alpha masks, scaling-grid under rotation/skew, Flash-exact rasterization |
| Timeline events | Partial | Exact nested event ordering (FRAME_CONSTRUCTED, exitFrame, child lifecycle), negative-depth remapping |
| 3D display | Partial | rotationX/rotationY stored and readable; projection of authored subtrees not implemented |
| flash.text.engine | Partial | TextBlock, TextLine, ElementFormat, ContentElement partially implemented |
| CSM grid fitting | Partial | DefineFontAlignZones decoded; per-glyph Canvas pixel snapping not yet applied |
| Audio timing | Partial | Exact seek under scripted jumps, MP3 encoder delay, browser clock drift are approximate |
| Touch input | Partial | Touch delivery works; full TouchEvent properties and multi-finger tracking incomplete |
| Loading | Partial | Runtime compilation of arbitrary remote SWF URLs and incremental progress incomplete |

### CLI error propagation

Diagnostics accumulate in a `DiagnosticsCollector` throughout the pipeline. At the CLI level:

- `warning`-level diagnostics are printed to stderr when `--warn-unknown` or `--verbose` is active.
- `error`-level diagnostics are printed to stderr unconditionally.
- If any `error`-level diagnostic exists for a given SWF file, the CLI marks that file as failed and continues to the next file.
- Exit code 0: no failed files. Exit code 1: one or more files failed.

---

## Testing Strategy

### Unit tests

150+ test files live in `swf2js/__tests__/`. Unit tests cover specific examples and edge cases for each module in isolation:

- **`swf-parser.js`**: header parsing, each compression type (FWS/CWS/ZWS), tag boundary edge cases (zero-length tags, long-form tag headers, truncated tag bodies), version out-of-range.
- **`tag-decoder.js`**: each tag type code maps to the correct typed struct; unknown tag code produces `UnknownTag`.
- **`pretty-printer.js`**: output for a small hand-crafted `SwfDocument` matches expected string structure.
- **`avm1-transpiler.js`**: each opcode produces syntactically valid JS; `DefineFunction2` register count is preserved.
- **`cfg-structurer.js`**: representative CFG topologies produce correct `if`/`while`/`do`-`while`/`switch` output; irreducible graphs fall back to `switch(_pc)`.
- **`avm2-transpiler.js`**: representative instruction sequences emit correct JS; multiname local-name appears in output; ES6 class structure is correct.
- **`bundle-emitter.js`**: emitted HTML contains a `<canvas>` element sized to stage dimensions; declared frame rate and background color appear in JS.

### Property-based tests (fast-check)

The project uses [fast-check](https://fast-check.dev/) for property-based testing, configured with a minimum of **100 runs per property**.

Each property test is tagged with a comment in the following format:
```
// Feature: swf-to-browser-transpiler, Property <N>: <property_text>
```

| Property | fast-check approach |
|----------|---------------------|
| **P1** Tag decoding registers all character IDs | Arbitrary sets of Define\* tags; assert `symbolTable.ids()` exactly matches the input character IDs |
| **P2** AVM1 register count preserved | Arbitrary `DefineFunction2` record with random N; assert emitted JS contains a local array of length N |
| **P3** AVM1 behavioral equivalence | Arbitrary pure AVM1 function + input vector; compare transpiled JS output against reference interpreter |
| **P4** AVM2 multiname local-name preserved | Arbitrary multiname record; assert local-name string appears in emitted property access |
| **P5** AVM2 class hierarchy mapping | Arbitrary AVM2 class definition; assert ES6 `extends` present for superclasses; all methods present |
| **P6** AVM2 behavioral equivalence | Arbitrary pure AVM2 method + input vector; compare transpiled JS against reference AVM2 interpreter |
| **P7** Codec-handler round-trip | Arbitrary codec ID and handler stub; `lookupCodec(id) === handler` |
| **P8** Emitted bundle is valid ES2020 | Arbitrary SWF from corpus; parse emitted `bundle.js` with `acorn`; assert no syntax error |
| **P9** swflib installs flash package tree | Load assembled `swoof.js` in jsdom; assert `globalThis.flash.display.MovieClip` is a constructor |
| **P10** Timeline data round-trip | Arbitrary decoded SWF; serialize with `serializeTimelineData()`; deserialize; assert frame count and character IDs match |

### Integration tests

Integration tests in `swf2js/__tests__/integration/corpus.test.js` run the full pipeline against the demo SWFs under `demos/` and the broader SWF corpus:

- Every `.swf` file parses without an unhandled exception (Requirement 1.8).
- Every `.swf` file decodes without data-boundary violations (Requirement 2.4).
- The emitted `bundle.js` for each corpus file passes ES2020 syntax validation.
- The HTML `<canvas>` in each emitted bundle is sized to the SWF stage dimensions.

Integration tests are slower and run separately from the unit/property test suite (`npm run test:integration`).

### Test runner setup

```jsonc
// package.json (excerpt)
{
  "scripts": {
    "test":             "vitest --run",
    "test:integration": "vitest --run --config vitest.integration.config.ts"
  }
}
```

Property tests use `fc.assert(fc.property(...))` with `{ numRuns: 100 }` (minimum). Corpus-based integration tests read files from the `demos/` directory and the broader SWF corpus at test time.

---

## Appendix: SWF Binary Format Essentials

Key facts from the SWF-19 specification that inform the parser design:

- **Header**: 3-byte signature (`FWS` / `CWS` / `ZWS`), 1-byte version, 4-byte file length (LE). For compressed SWFs, everything after the first 8 bytes is compressed.
- **RECT**: Variable-bit-width structure. First 5 bits = `Nbits`; then four `Nbits`-wide signed integers (xMin, xMax, yMin, yMax). All values in twips (1/20 pixel).
- **Frame rate**: UI16 in 8.8 fixed-point (high byte = integer part, low byte = fractional part).
- **Tag record**: Short form has a 10-bit type code and a 6-bit length field. Long form uses a 16-bit `0x3F` sentinel length followed by a UI32 length. Tag code 0 = `End`.
- **Character IDs**: UI16, unique per SWF file, used as keys in the `SymbolTable`.
- **Matrix**: Bit-packed with optional scale, rotate, and translate components; each component group is preceded by a presence flag bit.
- **AVM1 bytecode**: Variable-length instruction stream in `DoAction` / `DoInitAction` / `DefineButton` data. Instructions with a length field use a UI16 body length immediately after the opcode byte. Terminated by opcode `0x00`.
- **ABC (AVM2)**: Complete method bodies with verified typed bytecode; must be parsed per the AVM2 specification before transpilation. Each method body carries a maximum-stack-depth hint and a local-variable count.
- **Compression**: CWS uses zlib (deflate); ZWS uses LZMA. The decompressor in `swf2js/parser/decompressor.js` uses Node.js's built-in `zlib` module for deflate and the `lzma-js` npm package for LZMA.
