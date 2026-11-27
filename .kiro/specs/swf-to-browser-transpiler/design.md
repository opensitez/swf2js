# Design Document: SWF-to-Browser Transpiler (swoof)

## Overview

swoof is the SWF-to-browser transpiler built for the Kiroween project. It is a TypeScript CLI tool that reads compiled `.swf` binary files and emits self-contained HTML5 + ES2020 JavaScript bundles that run in any modern browser without a Flash plugin or runtime emulator.

The core approach is **static transpilation**: the tool parses SWF structure and bytecode once at build time and emits JavaScript that the browser executes directly. No Flash interpreter is shipped to the browser. This keeps output bundles lean and predictable, at the cost of needing to handle every SWF construct at transpile time rather than deferring unknown behavior to a runtime.

Both ActionScript 2 (AVM1, SWF versions 1–8) and ActionScript 3 (AVM2, SWF versions 9+) are in scope. The initial focus is format completeness — all tags parsed and decoded — before full bytecode coverage.

---

## Architecture

The pipeline has four sequential stages. Each stage communicates through typed in-memory data structures; no stage writes intermediate files.

```mermaid
flowchart LR
    SWF([".swf file"]) --> P["Parse\n(SWF_Parser)"]
    P --> D["Decode\n(Tag_Decoder)"]
    D --> T["Transpile\n(AVM1_Transpiler\nAVM2_Transpiler\nTimeline_Engine\nShape_Renderer\n(Canvas 2D / WebGL)\n...)"]
    T --> E["Emit\n(Bundle_Emitter)"]
    E --> Bundle(["HTML + JS\nbundle"])
```

| Stage | Input | Output | Key concern |
|-------|-------|--------|-------------|
| **Parse** | Raw bytes | `SwfDocument` (header + ordered `RawTag[]`) | Binary framing, compression, tag boundaries |
| **Decode** | `SwfDocument` | `SymbolTable` + typed `Tag[]` | Type-safe tag structs, character registration |
| **Transpile** | Typed tags + `SymbolTable` | `TranspileResult` (JS fragments, asset buffers) | AVM1/AVM2 semantics → ES2020, Canvas 2D / WebGL — browser rendering APIs, timeline/display-list model |
| **Emit** | `TranspileResult` | HTML file + JS file (+ optional asset files) | Bundle assembly, asset embedding, HTML boilerplate |

The CLI orchestrates the pipeline for each input file and owns error collection and exit-code logic.

---

## Components and Interfaces

### Module layout

```
src/
  cli.ts                  # Entry point, argument parsing, pipeline orchestration
  parser/
    swf-parser.ts         # SWF_Parser: binary → SwfDocument
    bit-reader.ts         # Bit-level reading helpers (ReadSB, ReadUB, ReadFB, etc.)
    decompressor.ts       # zlib / LZMA decompression wrappers
  decoder/
    tag-decoder.ts        # Tag_Decoder: RawTag[] → typed Tag[], populates SymbolTable
    tag-types.ts          # Union type for every known tag shape
    symbol-table.ts       # SymbolTable: Map<characterId, DecodedCharacter>
  transpiler/
    avm1/
      avm1-transpiler.ts  # AVM1_Transpiler: AVM1 bytecode → JS function bodies
      avm1-opcodes.ts     # Opcode constants and dispatch table
    avm2/
      avm2-transpiler.ts  # AVM2_Transpiler: ABC bytecode → JS function bodies
      abc-reader.ts       # ABC binary format reader
      avm2-instructions.ts
    timeline/
      timeline-codegen.ts # Emits the Timeline_Engine JS stub
      display-list.ts     # Display list mutation types
    rendering/
      shape-renderer.ts   # DefineShape → Canvas 2D path commands
      bitmap-renderer.ts  # DefineBits* → drawImage calls
      text-renderer.ts    # DefineText/DefineEditText → Canvas text / <input>
      webgl-renderer.ts    # WebGL sprite-batch renderer for bitmap-heavy SWFs
    audio/
      sound-player.ts     # Sound_Player stub codegen + codec-handler registry
  emitter/
    bundle-emitter.ts     # Bundle_Emitter: assembles HTML + JS output
    asset-encoder.ts      # Base64 / data-URI helpers
  model/
    swf-document.ts       # SwfDocument, SwfHeader, RawTag types
    transpile-result.ts   # TranspileResult intermediate types
  pretty-printer/
    pretty-printer.ts     # Pretty_Printer: SwfDocument → human-readable string
  util/
    diagnostics.ts        # Warning / error collection, structured log entries
    logger.ts             # CLI output formatting (--verbose, --warn-unknown)
```

### Key interfaces

```typescript
// parser output
interface SwfDocument {
  header: SwfHeader;
  tags: RawTag[];
}

interface SwfHeader {
  signature: "FWS" | "CWS" | "ZWS";
  version: number;
  fileLength: number;
  frameSize: Rect;
  frameRate: number;   // 8.8 fixed-point, frames per second
  frameCount: number;
}

interface RawTag {
  code: number;
  length: number;
  data: Uint8Array;
  offset: number;      // byte offset in decompressed body
}

// decoder output
interface SymbolTable {
  get(id: number): DecodedCharacter | undefined;
  set(id: number, char: DecodedCharacter): void;
  ids(): number[];
}

type DecodedCharacter =
  | ShapeCharacter
  | MorphShapeCharacter
  | BitmapCharacter
  | SoundCharacter
  | SpriteCharacter
  | FontCharacter
  | TextCharacter
  | EditTextCharacter
  | ButtonCharacter
  | VideoStreamCharacter;
```

#### Button and video character stubs

**DefineButton 1–2** decodes into a `ButtonCharacter` struct that holds a `characterId` and a `states` array describing which child shapes appear in each button state (up, over, down, hit). Interactive hit-test and event wiring (mouse events, `on(press)` handlers) are out of scope for v1. Buttons are decoded, registered in the `SymbolTable`, and rendered as static shapes only.

**DefineVideoStream** decodes into a `VideoStreamCharacter` stub that holds `characterId`, `width`, `height`, and `codec`. Video playback is explicitly out of scope for v1. The tag is decoded and stored in the `SymbolTable`; the `Bundle_Emitter` emits a `<!-- video character <id>: playback not supported in v1 -->` placeholder comment in the bundle at the point where the video would be placed.

```typescript
interface ButtonCharacter {
  characterId: number;
  states: ButtonState[];
}

interface VideoStreamCharacter {
  characterId: number;
  width: number;
  height: number;
  codec: number;
}
```

`ButtonCharacter` and `VideoStreamCharacter` are included in the `DecodedCharacter` union above.

#### Rendering target

The Shape_Renderer targets Canvas 2D by default. For SWFs that are bitmap-heavy or apply many simultaneous transforms (detected by a high PlaceObject density in the decoded tag list), the Bundle_Emitter may switch the rendering target to WebGL. Both are native browser APIs — no external library is required. The WebGL path uses a simple sprite-batch renderer: bitmaps are uploaded as WebGL textures and drawn with a quad shader; vector shapes are pre-rasterized to an OffscreenCanvas and uploaded as textures. The choice between Canvas 2D and WebGL is made once per SWF at emit time and is not mixed within a single bundle.

```typescript
// transpiler output
interface TranspileResult {
  jsFragments: string[];        // ordered JS code blocks to concatenate
  assets: AssetEntry[];         // binary assets (bitmaps, audio)
  diagnostics: Diagnostic[];
}

interface AssetEntry {
  id: number;
  type: "bitmap" | "audio";
  mimeType: string;
  data: Uint8Array;
}

interface Diagnostic {
  level: "warning" | "error";
  stage: "parse" | "decode" | "transpile" | "emit";
  message: string;
  context?: Record<string, unknown>;
}
```

### CLI interface

The npm package name is `swoof`. The `package.json` bin entry is:

```json
{
  "bin": { "swoof": "dist/cli.js" }
}
```

```typescript
interface CliOptions {
  inputFiles: string[];
  outputDir: string;
  verbose: boolean;
  warnUnknown: boolean;
}
```

### Output file naming convention

For each input file `<name>.swf`, the `Bundle_Emitter` writes two files:

```
<outputDir>/<name>/index.html
<outputDir>/<name>/bundle.js
```

The `<name>` is derived from the input file's basename with the `.swf` extension removed. If two input files share the same basename (e.g. `foo/game.swf` and `bar/game.swf`), the second collision is written to `<outputDir>/game_2/`, the third to `<outputDir>/game_3/`, and so on. The suffix is assigned in the order the conflicting files are encountered on the command line.

### Logger interface

`src/util/logger.ts` provides a thin wrapper over `process.stdout`/`process.stderr` that respects the `--verbose` and `--warn-unknown` flags passed from the CLI.

```typescript
interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  verbose(msg: string): void;  // only emits when --verbose is active
}
```

`warn` output is gated on `--warn-unknown` for tag/opcode diagnostics and is always emitted when `--verbose` is active. `error` always writes to stderr regardless of flags.

## Data Models

### SWF document model

The `SwfDocument` captures everything the SWF_Parser extracts from the binary. The ordered `tags` array mirrors the on-disk order exactly, which is required for frame-faithful timeline reconstruction.

```typescript
interface Rect {
  xMin: number; xMax: number;
  yMin: number; yMax: number;
  // all in twips (1/20 px)
}

interface Matrix {
  a: number; b: number;
  c: number; d: number;
  tx: number; ty: number;
}

interface ColorTransform {
  rMult: number; gMult: number; bMult: number; aMult: number;
  rAdd: number;  gAdd: number;  bAdd: number;  aAdd: number;
}
```

### Timeline model

The timeline is represented as an array of frames, each holding its mutations and scripts:

```typescript
interface TimelineFrame {
  label?: string;
  mutations: (PlaceMutation | RemoveMutation)[];
  scripts: CompiledScript[];  // transpiled AVM1/AVM2 function references
}

type PlaceMutation = {
  type: "place";
  depth: number;
  characterId?: number;    // absent = modify mode
  matrix?: Matrix;
  colorTransform?: ColorTransform;
  name?: string;
};

type RemoveMutation = {
  type: "remove";
  depth: number;
};

interface CompiledScript {
  frameIndex: number;         // 0-based frame the script runs on
  jsSource: string;           // transpiled JS function body (IIFE)
  origin: "avm1" | "avm2";
}
```

### AVM1 / AVM2 IR

Both transpilers operate on a simple internal representation before emitting JavaScript text:

```typescript
// AVM1
interface Avm1Function {
  name: string;
  paramCount: number;
  registerCount: number;
  body: Avm1Instruction[];
}

// AVM2
interface AbcMethod {
  name: string;
  paramTypes: string[];
  returnType: string;
  body: Avm2Instruction[];
}

interface AbcClass {
  name: string;
  superName?: string;
  interfaces: string[];
  constructor: AbcMethod;
  instanceMethods: AbcMethod[];
  staticMethods: AbcMethod[];
}
```

### Codec-handler registry

```typescript
type CodecHandler = (rawBytes: Uint8Array) => Promise<AudioBuffer>;

interface CodecRegistry {
  register(codecId: number, handler: CodecHandler): void;
  lookup(codecId: number): CodecHandler | undefined;
}
```

The `codecId` values correspond to SWF codec constants (2 = MP3, 1 = ADPCM, 0 = uncompressed PCM, 6 = Nellymoser, 11 = Speex). The built-in `Sound_Player` registers only the MP3 handler at startup.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Tag decoding registers all character IDs

*For any* `SwfDocument` whose tag list contains a set of Define* tags with character IDs C, decoding that document SHALL register exactly the IDs in C in the `SymbolTable` — no more, no fewer.

**Validates: Requirements 2.1**

---

### Property 2: AVM1 register count preservation

*For any* AVM1 `DefineFunction2` bytecode record that declares N registers, the transpiled JavaScript function body SHALL contain a local array declaration of length N.

**Validates: Requirements 4.4**

---

### Property 3: AVM1 behavioral equivalence

*For any* AVM1 function with pure-function semantics (no display-list side effects, no I/O) and any valid input vector for that function, the transpiled JavaScript function SHALL return a value that is equivalent to the value returned by a reference AVM1 interpreter given the same inputs.

**Validates: Requirements 4.6**

---

### Property 4: AVM2 multiname local-name preservation

*For any* AVM2 multiname record, the JavaScript property-access expression emitted by the AVM2_Transpiler SHALL contain the local-name component of that multiname as a property identifier.

**Validates: Requirements 5.4**

---

### Property 5: AVM2 class hierarchy mapping

*For any* AVM2 class definition that declares a superclass, the emitted ES2020 class declaration SHALL use the `extends` keyword with the superclass name, and all instance methods of the AVM2 class SHALL appear as methods on the emitted ES2020 class.

**Validates: Requirements 5.5**

---

### Property 6: AVM2 behavioral equivalence

*For any* AVM2 method with pure-function semantics and any valid input vector, the transpiled JavaScript function SHALL return a value equivalent to the value returned by a reference AVM2 interpreter given the same inputs.

**Validates: Requirements 5.6**

---

### Property 7: Codec-handler round-trip

*For any* codec identifier `id` and any `CodecHandler` function `h`, registering `h` for `id` via `CodecRegistry.register(id, h)` and then calling `CodecRegistry.lookup(id)` SHALL return `h`.

**Validates: Requirements 9.6**

---

### Property 8: Emitted bundle is syntactically valid ES2020

*For any* SWF binary that completes transpilation without an unrecoverable error, the JavaScript emitted in the output bundle SHALL parse without syntax errors under an ES2020-compliant JavaScript parser.

**Validates: Requirements 11.6**

---

## Error Handling

### Parse stage

- **Compression failure** (corrupt zlib/LZMA body): emit a top-level error diagnostic, abort parsing, return an empty `SwfDocument` with the error attached.
- **Tag boundary overrun** (tag length exceeds remaining bytes): record a `warning`-level diagnostic with the tag offset, skip the offending tag, continue parsing subsequent tags.
- **Out-of-range SWF version**: emit a `warning`-level diagnostic, continue parsing.
- **Unknown signature bytes**: emit an `error`-level diagnostic, abort.

### Decode stage

- **Unknown tag code**: wrap raw bytes in an `UnknownTag` record, emit a `warning` (gated on `--warn-unknown`).
- **Tag data underrun** (declared fields exceed tag byte length): emit an `error` diagnostic for that tag, store a partial decode, continue.

### Transpile stage

- **Unsupported AVM1 opcode**: emit a JS `throw new Error("Unsupported AVM1 opcode 0x<XX>")` at the opcode site, emit a `warning` diagnostic.
- **Unsupported AVM2 instruction**: emit a JS `throw new Error("Unsupported AVM2 instruction <name>")` at the instruction site, emit a `warning` diagnostic.
- **Unsupported audio codec**: substitute a silent audio buffer, emit a structured `warning` naming the codec identifier and character ID.
- **Missing character reference**: if a PlaceObject references a character ID not in the SymbolTable, emit a `warning` and skip the placement.

### Emit stage

- **Asset embedding failure** (e.g., base64 conversion error): emit an `error` diagnostic, substitute an empty asset reference, continue.

### CLI error propagation

Diagnostics accumulate in a `Diagnostic[]` throughout the pipeline. At the CLI level:
- `warning`-level diagnostics are printed to stderr when `--warn-unknown` or `--verbose` is active.
- `error`-level diagnostics are printed to stderr unconditionally.
- If any `error`-level diagnostic exists for a given SWF file, the CLI marks that file as failed and continues to the next file.
- Exit code 0: no failed files. Exit code 1: one or more failed files.

---

## Testing Strategy

### Unit tests

Unit tests cover specific examples and edge cases for each module in isolation:

- **SWF_Parser**: header parsing, each compression type (FWS/CWS/ZWS), tag boundary edge cases (zero-length tags, long-form tag headers, truncated tag bodies), version out-of-range handling.
- **Tag_Decoder**: each tag type code maps to the correct typed struct; unknown tag code produces `UnknownTag`.
- **Pretty_Printer**: output for a small hand-crafted `SwfDocument` matches expected string structure for header fields and tag entries.
- **AVM1_Transpiler**: each opcode produces syntactically valid JS; `DefineFunction2` register count is preserved.
- **AVM2_Transpiler**: representative instruction sequences emit correct JS; multiname local-name appears in output; ES6 class structure is correct.
- **CodecRegistry**: register/lookup for known codec IDs; lookup for unregistered ID returns `undefined`.
- **Bundle_Emitter**: emitted HTML contains a `<canvas>` element; declared frame rate and background color appear in JS.

### Property-based tests (fast-check)

The project uses [fast-check](https://fast-check.dev/) for property-based testing, configured with a minimum of **100 runs per property**.

Each property test is tagged with a comment in the following format:
```
// Feature: swf-to-browser-transpiler, Property <N>: <property_text>
```

| Property | fast-check approach |
|----------|---------------------|
| **P1** Tag decoding registers all character IDs | Arbitrary sets of Define* tags; assert `symbolTable.ids()` exactly matches the input character IDs |
| **P2** AVM1 register count preserved | Arbitrary `DefineFunction2` record with random register count N; assert emitted JS contains `new Array(N)` |
| **P3** AVM1 behavioral equivalence | Arbitrary pure AVM1 function + input vector; compare transpiled JS output against reference interpreter output |
| **P4** AVM2 multiname local-name preserved | Arbitrary multiname record; assert local-name string appears in emitted property access |
| **P5** AVM2 class hierarchy mapping | Arbitrary AVM2 class definition; assert ES6 `extends` present for superclasses; all methods present |
| **P6** AVM2 behavioral equivalence | Arbitrary pure AVM2 method + input vector; compare transpiled JS against reference AVM2 interpreter |
| **P7** Codec-handler round-trip | Arbitrary codec ID and handler stub; `lookup(id) === handler` |
| **P8** Emitted bundle is valid ES2020 | Arbitrary SWF from corpus; parse emitted JS with `acorn` or equivalent; assert no syntax error |

### Integration tests

Integration tests run the full pipeline against the SWF corpus in `/Users/youness/swoof/Swf/`:

- Every `.swf` file parses without an unhandled exception (Requirement 1.8).
- Every `.swf` file decodes without data-boundary violations (Requirement 2.4).
- The emitted bundle for each corpus file passes ES2020 syntax validation.
- The HTML `<canvas>` in each emitted bundle is sized to the SWF stage dimensions.

Integration tests are slower and run separately from the unit/property test suite (e.g., `npm run test:integration`).

### Test runner setup

```jsonc
// package.json (excerpt)
{
  "scripts": {
    "test": "vitest --run",
    "test:integration": "vitest --run --config vitest.integration.config.ts"
  }
}
```

Property tests use fast-check's `fc.assert(fc.property(...))` with `{ numRuns: 100 }` (minimum). Corpus-based integration tests read files from the `Swf/` directory at test time.

---

## Appendix: SWF Binary Format Essentials

Key facts from the SWF-19 specification that inform the parser design:

- **Header**: 3-byte signature (`FWS`/`CWS`/`ZWS`), 1-byte version, 4-byte file length (LE). For compressed files, everything after the first 8 bytes is compressed.
- **RECT**: Variable-bit-width structure. First 5 bits = `Nbits`; then four `Nbits`-wide signed integers (xMin, xMax, yMin, yMax).
- **Frame rate**: UI16 in 8.8 fixed-point (high byte = integer part).
- **Tag record**: Short form has 10-bit type, 6-bit length. Long form uses a 16-bit `0x3F` sentinel length followed by a UI32 length. Tag code 0 = `End`.
- **Character IDs**: UI16, unique per SWF file.
- **Matrix**: Bit-packed with optional scale, rotate, and translate components.
- **AVM1 bytecode**: Variable-length instruction stream in `DoAction`/`DoInitAction` data. Terminated by opcode `0x00`.
- **ABC (AVM2)**: Complete method bodies with verified typed bytecode; must be parsed per the AVM2 spec before transpilation.
