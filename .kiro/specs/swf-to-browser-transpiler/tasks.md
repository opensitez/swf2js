# Implementation Plan: SWF-to-Browser Transpiler (Kiroween)

## Overview

Implement Kiroween as a TypeScript CLI tool following the four-stage pipeline: Parse → Decode → Transpile → Emit. Tasks are ordered to match the pipeline and build incrementally, so each step produces integrated, runnable code rather than orphaned modules.

## Tasks

- [ ] 1. Project scaffold and core type definitions
  - Initialize a Node.js + TypeScript project with `npm init` and `tsc --init`
  - Configure `tsconfig.json` for `ES2020` target, `NodeNext` module resolution, `strict: true`, and output to `dist/`
  - Add `vitest` and `fast-check` as dev dependencies; add `acorn` for ES2020 syntax validation in tests
  - Create the full `src/` directory tree as defined in the design module layout
  - Define all shared interfaces and types in `src/model/swf-document.ts` (`SwfDocument`, `SwfHeader`, `RawTag`, `Rect`, `Matrix`, `ColorTransform`) and `src/model/transpile-result.ts` (`TranspileResult`, `AssetEntry`, `Diagnostic`)
  - Implement `src/util/diagnostics.ts` — `Diagnostic` type and a `DiagnosticsCollector` class with `warn()`, `error()`, and `all()` methods
  - Add `"test": "vitest --run"` and `"build": "tsc"` scripts to `package.json`
  - _Requirements: 1.1, 11.6, 12.1_

- [ ] 2. SWF binary parser
  - [ ] 2.1 Implement bit-level reader
    - Write `src/parser/bit-reader.ts` with a `BitReader` class that wraps a `Uint8Array` and exposes `readUB(n)`, `readSB(n)`, `readFB(n)`, `readUI8()`, `readUI16()`, `readUI32()`, `readSI16()`, and `align()` methods
    - _Requirements: 1.1_

  - [ ] 2.2 Implement decompressor
    - Write `src/parser/decompressor.ts` using Node's built-in `zlib.inflateSync` for CWS bodies and the `lzma-native` or `@napi-rs/lzma` package for ZWS bodies
    - Return decompressed bytes or throw a structured error that the caller converts to a `Diagnostic`
    - _Requirements: 1.2, 1.3_

  - [ ] 2.3 Implement SWF_Parser
    - Write `src/parser/swf-parser.ts` — `parse(bytes: Uint8Array): SwfDocument` function
    - Read 3-byte signature, detect FWS/CWS/ZWS and decompress when needed; emit `error` diagnostic and return empty document on unknown signature or decompression failure
    - Read version (UI8), file length (UI32 LE), frame size (RECT via `BitReader`), frame rate (UI16 8.8 fixed-point), frame count (UI16)
    - Emit `warning` for version < 1 or > 45 and continue
    - Parse tag records in a loop: short-form (10-bit type + 6-bit length) and long-form (sentinel `0x3F` + UI32 length); stop at `End` tag (code 0)
    - On tag boundary overrun record a `warning` diagnostic for that tag and advance to the next boundary
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7_

  - [ ]* 2.4 Write unit tests for SWF_Parser
    - Test FWS header parsing with a minimal hand-crafted buffer
    - Test CWS and ZWS decompression paths (use fixtures or small generated buffers)
    - Test long-form tag header parsing and tag boundary overrun (warning emitted, parsing continues)
    - Test version out-of-range (warning emitted)
    - _Requirements: 1.1–1.7_

- [ ] 3. Tag decoder and Symbol Table
  - [ ] 3.1 Implement SymbolTable
    - Write `src/decoder/symbol-table.ts` implementing the `SymbolTable` interface: `get(id)`, `set(id, char)`, `ids()` backed by a `Map<number, DecodedCharacter>`
    - _Requirements: 2.1_

  - [ ] 3.2 Define tag union types
    - Write `src/decoder/tag-types.ts` with TypeScript interfaces for every known tag shape listed in Requirements 2.1 and 2.2 (DefineShape 1–4, DefineMorphShape 1–2, DefineBits, DefineBitsJPEG 1–4, DefineBitsLossless 1–2, DefineSound, DefineSprite, DefineFont 1–4, DefineText 1–2, DefineEditText, DefineButton 1–2, DefineVideoStream, ShowFrame, PlaceObject 1–3, RemoveObject 1–2, DoAction, DoInitAction, DoABC, FrameLabel, SetBackgroundColor, FileAttributes, Metadata, End, UnknownTag)
    - _Requirements: 2.1, 2.2, 2.3_

  - [ ] 3.3 Implement Tag_Decoder
    - Write `src/decoder/tag-decoder.ts` — `decode(doc: SwfDocument, diagnostics: DiagnosticsCollector): { tags: Tag[]; symbolTable: SymbolTable }` function
    - Dispatch each `RawTag` by code to a typed decoder; register Define* characters in the SymbolTable by character ID
    - On unknown tag code store an `UnknownTag` record and emit a gated `warning`
    - On tag data underrun store a partial decode and emit an `error` diagnostic
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [ ]* 3.4 Write unit tests for Tag_Decoder
    - Test that each major tag code produces the correct typed struct
    - Test that unknown tag codes produce `UnknownTag` with raw bytes preserved
    - Test that all Define* tags register their character IDs in the SymbolTable
    - _Requirements: 2.1–2.4_

- [ ] 4. Pretty-Printer
  - [ ] 4.1 Implement Pretty_Printer
    - Write `src/pretty-printer/pretty-printer.ts` — `prettyPrint(doc: SwfDocument, symbolTable: SymbolTable): string` function
    - Format header fields (signature, version, frameSize, frameRate, frameCount) followed by each tag in declaration order with its type name and key fields
    - For character-definition tags include character ID and type name
    - For PlaceObject tags include depth, character ID (if present), and matrix values
    - _Requirements: 3.1, 3.2, 3.3_

  - [ ]* 4.2 Write unit tests for Pretty_Printer
    - Test output for a small hand-crafted `SwfDocument` matches the expected string structure
    - Test that PlaceObject output includes depth, character ID, and matrix
    - _Requirements: 3.1–3.3_

- [ ] 5. Checkpoint — parser, decoder, and pretty-printer
  - Ensure all tests pass for tasks 1–4. Run `npm test`. Ask the user if questions arise.

- [ ] 6. AVM1 transpiler
  - [ ] 6.1 Define AVM1 opcode constants and dispatch table
    - Write `src/transpiler/avm1/avm1-opcodes.ts` with numeric constants for every AVM1 opcode listed in Requirement 4.2 and a dispatch map from opcode to handler signature
    - _Requirements: 4.2_

  - [ ] 6.2 Implement AVM1_Transpiler
    - Write `src/transpiler/avm1/avm1-transpiler.ts` — `transpileAvm1(bytecode: Uint8Array, diagnostics: DiagnosticsCollector): string` function
    - Parse the variable-length AVM1 instruction stream (terminated by `0x00`)
    - Emit a JS function body string for each recognized opcode per the dispatch table; for `DefineFunction2` emit a local `registers` array of length N (where N is the declared register count)
    - Map AVM1 built-in objects (_root, _level0, MovieClip, Math, String, Array, Object) to JS equivalents or generated stubs
    - For unsupported opcodes emit `throw new Error("Unsupported AVM1 opcode 0x<XX>")` and a `warning` diagnostic
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

  - [ ]* 6.3 Write unit tests for AVM1_Transpiler
    - Test that each opcode from Requirement 4.2 produces syntactically valid JS (run through `acorn`)
    - Test that `DefineFunction2` with N registers emits a local array of length N
    - Test that an unsupported opcode emits a `throw` statement and a warning diagnostic
    - _Requirements: 4.1–4.5_

- [ ] 7. AVM2 transpiler
  - [ ] 7.1 Implement ABC binary reader
    - Write `src/transpiler/avm2/abc-reader.ts` — `readAbc(data: Uint8Array): AbcFile` function that parses the ABC file format: constant pools (integers, uints, doubles, strings, namespaces, multinames), method signatures, metadata, class definitions, and method bodies
    - _Requirements: 5.1_

  - [ ] 7.2 Implement AVM2_Transpiler
    - Write `src/transpiler/avm2/avm2-transpiler.ts` — `transpileAvm2(abcData: Uint8Array, diagnostics: DiagnosticsCollector): string` function
    - Parse `DoABC` data via `readAbc`; for each class emit an ES2020 `class` declaration using `extends` where a superclass is declared; map all instance and static methods to class method bodies
    - Transpile all AVM2 instructions listed in Requirement 5.2 using the dispatch table in `avm2-instructions.ts`
    - Resolve multinames to JS property accesses using the local-name component; emit a `warning` when a namespace qualifier is needed for disambiguation
    - For unsupported instructions emit `throw new Error("Unsupported AVM2 instruction <name>")` and a `warning` diagnostic
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [ ]* 7.3 Write unit tests for AVM2_Transpiler
    - Test representative instruction sequences emit syntactically valid JS
    - Test that a multiname's local-name string appears in the emitted property access
    - Test that a class with a superclass uses `extends` and all instance methods appear on the ES6 class
    - Test that an unsupported instruction emits `throw` and a warning
    - _Requirements: 5.1–5.5_

- [ ] 8. Checkpoint — AVM1 and AVM2 transpilers
  - Ensure all tests pass for tasks 6–7. Run `npm test`. Ask the user if questions arise.

- [ ] 9. Timeline and display list
  - [ ] 9.1 Define display list mutation types
    - Write `src/transpiler/timeline/display-list.ts` with `TimelineFrame`, `PlaceMutation`, and `RemoveMutation` interfaces from the design
    - _Requirements: 6.1–6.8_

  - [ ] 9.2 Implement Timeline_Engine code generator
    - Write `src/transpiler/timeline/timeline-codegen.ts` — `generateTimelineEngine(frames: TimelineFrame[], frameRate: number, diagnostics: DiagnosticsCollector): string`
    - Emit a JS `Timeline` class whose `play()` method uses `requestAnimationFrame` to advance frames at the declared frame rate
    - On each `ShowFrame` commit pending `PlaceMutation` and `RemoveMutation` entries to an internal display-list map keyed by depth, then trigger a render pass
    - For `PlaceMutation` with a `characterId` instantiate the referenced symbol; for modify-mode mutations update only the transform of the existing object at that depth
    - For `RemoveMutation` remove the entry at the given depth
    - For nested `SpriteCharacter` timelines generate independent nested `Timeline` instances that run in sync; expose a `stop()` / `play()` API on each
    - Expose a `gotoLabel(label: string)` method that jumps to the named `FrameLabel` target
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8_

  - [ ]* 9.3 Write unit tests for Timeline_Engine codegen
    - Test that PlaceMutation with characterId instantiates the symbol at the right depth
    - Test that RemoveMutation removes the entry at the given depth
    - Test that modify-mode PlaceMutation updates only the transform
    - Test that gotoLabel resolves a known label and throws for unknown
    - _Requirements: 6.1–6.8_

- [ ] 10. Shape and vector renderer
  - [ ] 10.1 Implement Shape_Renderer
    - Write `src/transpiler/rendering/shape-renderer.ts` — `generateShapeRenderer(shape: ShapeCharacter | MorphShapeCharacter, diagnostics: DiagnosticsCollector): string`
    - Emit Canvas 2D `beginPath` / `moveTo` / `lineTo` / `curveTo` / `closePath` calls that reproduce fill and stroke geometry from SWF shape records
    - Support all fill styles: solid color, linear gradient, radial gradient, focal gradient, and clipped bitmap fill (delegating bitmap fills to `drawImage` with the fill's affine transform)
    - Support line styles: solid-color strokes with the specified width, cap style (`butt` / `round` / `square`), and join style (`miter` / `round` / `bevel`)
    - For `DefineMorphShape` emit interpolation logic using the morph ratio from the containing PlaceObject tag
    - Prepend `canvas.setTransform(...)` from the display object's transformation matrix before each shape render
    - Apply color transforms via Canvas compositing or pixel manipulation
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_

  - [ ]* 10.2 Write unit tests for Shape_Renderer
    - Test solid-color fill emits `fillStyle` and `fill()` calls
    - Test linear gradient fill emits `createLinearGradient` calls
    - Test stroke emits `strokeStyle`, `lineWidth`, `lineCap`, and `lineJoin` assignments
    - Test that `setTransform` appears before the path commands
    - _Requirements: 7.1–7.6_

  - [ ] 10.3 Implement WebGL_Renderer
    - Write `src/transpiler/rendering/webgl-renderer.ts` — `generateWebGLRenderer(assets: AssetEntry[], diagnostics: DiagnosticsCollector): string`
    - Emit a WebGL sprite-batch renderer: upload bitmaps as WebGL textures via `gl.texImage2D`; draw each placed bitmap with a quad (two triangles) using a minimal vertex + fragment shader pair
    - Pre-rasterize vector shapes to an OffscreenCanvas and upload the result as a texture when the shape contains gradients or complex paths
    - The renderer exposes a `drawSprite(textureId, x, y, w, h, transform)` function in the emitted JS
    - _Requirements: 7.1, 7.2, 7.5, 8.4_

  - [ ]* 10.4 Write unit tests for WebGL_Renderer
    - Test that a bitmap asset produces a `texImage2D` call in the emitted JS
    - Test that a quad draw call references the correct texture ID
    - Test that `drawSprite` is present in the emitted output
    - _Requirements: 7.1, 8.4_

- [ ] 11. Bitmap handler
  - [ ] 11.1 Implement bitmap decoding in Tag_Decoder
    - In `src/decoder/tag-decoder.ts`, extend the decoder for `DefineBitsLossless` and `DefineBitsLossless2`: decompress the zlib-compressed pixel data with `zlib.inflateSync`; convert paletted or ARGB data to an RGBA `Uint8Array`; store the buffer in the SymbolTable
    - Extend the decoder for `DefineBitsJPEG` (1–4): store raw JPEG bytes in the SymbolTable for use by the Bundle_Emitter
    - _Requirements: 8.1, 8.2_

  - [ ] 11.2 Implement bitmap renderer
    - Write `src/transpiler/rendering/bitmap-renderer.ts` — `generateBitmapRenderer(bitmapId: number): string`
    - Emit `drawImage(bitmapImg_<id>, ...)` calls using the Canvas API, applying the affine transform from the fill style for bitmap fills
    - _Requirements: 8.4_

  - [ ]* 11.3 Write unit tests for bitmap handling
    - Test `DefineBitsLossless` produces an RGBA Uint8Array of the correct size
    - Test `DefineBitsJPEG` stores raw bytes in the SymbolTable
    - Test that the bitmap renderer emits a `drawImage` call with the correct asset reference
    - _Requirements: 8.1, 8.2, 8.4_

- [ ] 12. Audio system
  - [ ] 12.1 Implement codec-handler registry
    - Write `src/transpiler/audio/sound-player.ts` with the `CodecRegistry` class: `register(codecId, handler)` stores the handler; `lookup(codecId)` returns it or `undefined`
    - Register the MP3 handler (codec ID 2) at startup via `AudioContext.decodeAudioData`; leave ADPCM (1), PCM (0), Nellymoser (6), and Speex (11) unregistered
    - _Requirements: 9.6_

  - [ ] 12.2 Implement Sound_Player stub code generator
    - Extend `src/transpiler/audio/sound-player.ts` with `generateSoundPlayer(sounds: SoundCharacter[], diagnostics: DiagnosticsCollector): string`
    - For MP3-encoded sounds emit Web Audio API stubs: `decodeAudioData` decode call, `startSound(id)` scheduling via `AudioBufferSourceNode.start()`, and `stopSound(id)` via `AudioBufferSourceNode.stop()`
    - For non-MP3 codecs emit a `warning` diagnostic naming the codec and character ID; emit a silent AudioBuffer stub for that asset
    - For `SoundStream` sequences reconstruct interleaved stream frames into a single audio buffer and schedule continuous playback synchronized to the Timeline_Engine frame clock
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.7_

  - [ ]* 12.3 Write unit tests for the audio system
    - Test `CodecRegistry.register` / `lookup` round-trip for arbitrary codec ID and handler
    - Test that a DefineSound with codec 2 (MP3) emits `decodeAudioData` in the stub
    - Test that a DefineSound with an unsupported codec emits a warning and a silent stub
    - _Requirements: 9.1–9.7_

- [ ] 13. Text and font renderer
  - [ ] 13.1 Implement Text_Renderer
    - Write `src/transpiler/rendering/text-renderer.ts` — `generateTextRenderer(char: TextCharacter | EditTextCharacter, symbolTable: SymbolTable, diagnostics: DiagnosticsCollector): string`
    - For `DefineText`: emit Canvas `fillText` calls for each text record using the font size, color, and matrix from the tag; when embedded glyph paths are available in the SymbolTable use the glyph shape data instead of a system font
    - For `DefineEditText` (editable): emit code to create an HTML `<input>` or `<textarea>` overlaid on the canvas using absolute positioning
    - For `DefineEditText` (read-only): emit Canvas `fillText` calls with the initial text content
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

  - [ ] 13.2 Extend Tag_Decoder for font glyph records
    - In `src/decoder/tag-decoder.ts` extend the `DefineFont` (1–4) decoder to decode all glyph shape records and store them in the SymbolTable keyed by character code
    - _Requirements: 10.1_

  - [ ]* 13.3 Write unit tests for Text_Renderer
    - Test `DefineText` emits `fillText` with the correct font size and color
    - Test `DefineEditText` (editable) emits `<input>` creation code
    - Test `DefineEditText` (read-only) emits Canvas `fillText`
    - Test that embedded glyph paths are used when present
    - _Requirements: 10.1–10.4_

- [ ] 14. Checkpoint — rendering, audio, and text
  - Ensure all tests pass for tasks 9–13. Run `npm test`. Ask the user if questions arise.

- [ ] 15. Bundle emitter
  - [ ] 15.1 Implement asset encoder
    - Write `src/emitter/asset-encoder.ts` with `toDataUri(mimeType: string, data: Uint8Array): string` and `toBase64(data: Uint8Array): string` helpers
    - _Requirements: 8.3, 9.2_

  - [ ] 15.2 Implement Bundle_Emitter
    - Write `src/emitter/bundle-emitter.ts` — `emit(result: TranspileResult, swfPath: string, outputDir: string, diagnostics: DiagnosticsCollector): void`
    - Assemble a primary HTML file containing a `<canvas>` element sized (in CSS pixels) to the SWF stage dimensions converted from twips (`twips / 20`), and a `<script src="bundle.js">` reference
    - Set the canvas CSS background color from the `SetBackgroundColor` tag value in the `TranspileResult`
    - Add a CSS rule that scales the canvas to fit the viewport while preserving the stage aspect ratio
    - Assemble `bundle.js` by concatenating: transpiled ActionScript JS fragments, the Timeline_Engine stub, the Sound_Player stub, and all asset data URIs (embedded as `const bitmapImg_<id>` / `const audioData_<id>` assignments)
    - Detect bitmap-heavy SWFs by counting PlaceObject tags with bitmap character references in the TranspileResult; if the count exceeds 20, switch the rendering target to WebGL and include the WebGL_Renderer stub instead of Canvas 2D draw calls in bundle.js
    - Add a top-level `window.addEventListener("load", () => timeline.play())` call so playback begins without user interaction
    - Write both files to the output directory; on asset embedding failure emit an `error` diagnostic, substitute an empty asset reference, and continue
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

  - [ ]* 15.3 Write unit tests for Bundle_Emitter
    - Test that emitted HTML contains a `<canvas>` element
    - Test that the declared frame rate and background color appear in the emitted JS
    - Test that asset data URIs are present for bitmap and audio assets
    - Test that an asset embedding failure emits an error diagnostic and produces an empty asset reference
    - _Requirements: 11.1–11.5_

- [ ] 16. CLI
  - [ ] 16.1 Implement CLI entry point
    - Write `src/cli.ts` using Node's `process.argv` or a minimal arg-parser (e.g., `minimist`) with no additional runtime dependencies
    - Parse positional `.swf` file paths, `--output-dir <path>` (default: `process.cwd()`), `--verbose`, `--warn-unknown`, and `--version`
    - For each input file: run the full Parse → Decode → Transpile → Emit pipeline; collect diagnostics; print `warning` diagnostics to stderr when `--warn-unknown` or `--verbose`; print `error` diagnostics unconditionally
    - On unrecoverable error for a single file: print the error to stderr, skip the file, continue
    - After all files: exit with code 0 if no unrecoverable errors, code 1 otherwise
    - Add `"bin": { "kiroween": "dist/cli.js" }` to `package.json`
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [ ]* 16.2 Write unit tests for CLI
    - Test `--version` prints version string and exits 0
    - Test `--output-dir` routes output to the specified directory
    - Test that a failed SWF does not prevent processing of subsequent files
    - Test exit code 0 when no errors, exit code 1 when any file fails
    - _Requirements: 12.1–12.7_

- [ ] 17. Checkpoint — bundle emitter and CLI
  - Ensure all tests pass for tasks 15–16. Run `npm test`. Ask the user if questions arise.

- [ ] 18. Property-based test suite
  - [ ] 18.1 Write property test for P1: tag decoding registers all character IDs
    - Generate arbitrary sets of Define* tags with random character IDs; assert `symbolTable.ids()` exactly matches the input set — no more, no fewer
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 1: Tag decoding registers all character IDs`
    - **Property 1: Tag decoding registers all character IDs**
    - **Validates: Requirements 2.1**

  - [ ] 18.2 Write property test for P2: AVM1 register count preservation
    - Generate arbitrary `DefineFunction2` records with random register count N; assert emitted JS contains `new Array(N)` or equivalent declaration of length N
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 2: AVM1 register count preserved`
    - **Property 2: AVM1 register count preservation**
    - **Validates: Requirements 4.4**

  - [ ] 18.3 Write property test for P3: AVM1 behavioral equivalence
    - Generate arbitrary pure AVM1 functions and input vectors; compare transpiled JS output against a minimal reference AVM1 interpreter; assert equivalent return values
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 3: AVM1 behavioral equivalence`
    - **Property 3: AVM1 behavioral equivalence**
    - **Validates: Requirements 4.6**

  - [ ] 18.4 Write property test for P4: AVM2 multiname local-name preservation
    - Generate arbitrary AVM2 multiname records; assert the local-name string appears as a property identifier in the emitted JS expression
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 4: AVM2 multiname local-name preserved`
    - **Property 4: AVM2 multiname local-name preservation**
    - **Validates: Requirements 5.4**

  - [ ] 18.5 Write property test for P5: AVM2 class hierarchy mapping
    - Generate arbitrary AVM2 class definitions; assert ES6 `extends` is present for declared superclasses; assert all instance methods appear on the emitted class
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 5: AVM2 class hierarchy mapping`
    - **Property 5: AVM2 class hierarchy mapping**
    - **Validates: Requirements 5.5**

  - [ ] 18.6 Write property test for P6: AVM2 behavioral equivalence
    - Generate arbitrary pure AVM2 methods and input vectors; compare transpiled JS against a minimal reference AVM2 interpreter; assert equivalent return values
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 6: AVM2 behavioral equivalence`
    - **Property 6: AVM2 behavioral equivalence**
    - **Validates: Requirements 5.6**

  - [ ] 18.7 Write property test for P7: codec-handler round-trip
    - Generate arbitrary codec IDs (0–255) and stub handler functions; assert `registry.lookup(id) === handler` after `registry.register(id, handler)`
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 7: Codec-handler round-trip`
    - **Property 7: Codec-handler round-trip**
    - **Validates: Requirements 9.6**

  - [ ] 18.8 Write property test for P8: emitted bundle is valid ES2020
    - For each SWF in the corpus run the full pipeline; parse the emitted JS with `acorn` (ES2020); assert no syntax errors are thrown
    - Annotate: `// Feature: swf-to-browser-transpiler, Property 8: Emitted bundle is valid ES2020`
    - **Property 8: Emitted bundle is syntactically valid ES2020**
    - **Validates: Requirements 11.6**

- [ ] 19. Integration tests against SWF corpus
  - [ ] 19.1 Implement corpus integration test runner
    - Write `src/__tests__/integration/corpus.test.ts`; use `vitest` configured via `vitest.integration.config.ts` (separate from unit tests)
    - Add `"test:integration": "vitest --run --config vitest.integration.config.ts"` to `package.json`
    - Enumerate all `.swf` files in `/Users/youness/swoof/Swf/` recursively
    - _Requirements: 1.8, 2.4_

  - [ ] 19.2 Assert parse without unhandled exception
    - For each corpus file call `parse(bytes)` and assert no exception is thrown; assert the returned `SwfDocument` has a non-null `header`
    - _Requirements: 1.8_

  - [ ] 19.3 Assert decode without data-boundary violations
    - For each corpus file call `decode(doc)` after parsing; assert no `error`-level diagnostic of type `data-boundary-violation` is produced
    - _Requirements: 2.4_

  - [ ] 19.4 Assert emitted bundle passes ES2020 syntax validation
    - For each corpus file run the full pipeline and parse the emitted JS with `acorn`; assert no `SyntaxError`
    - _Requirements: 11.6_

  - [ ] 19.5 Assert emitted canvas dimensions match SWF stage
    - For each corpus file parse the HTML output and assert the `<canvas>` width and height attributes match the SWF stage dimensions (frameSize xMax/yMax converted from twips)
    - _Requirements: 11.1_

- [ ] 20. Final checkpoint — full suite green
  - Run `npm test` (unit + property tests) and `npm run test:integration`. Ensure all tests pass. Ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Checkpoints at tasks 5, 8, 14, 17, and 20 ensure incremental validation
- Property tests use `fast-check` with a minimum of 100 runs per property (`{ numRuns: 100 }`)
- Unit tests are complementary to property tests; both run via `npm test`
- Integration tests run separately via `npm run test:integration` and read the SWF corpus from `/Users/youness/swoof/Swf/`
- Twip conversion: 1 twip = 1/20 CSS pixel; divide all SWF dimension values by 20 for Canvas sizing

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "2.2"] },
    { "id": 2, "tasks": ["2.3"] },
    { "id": 3, "tasks": ["2.4", "3.1", "3.2"] },
    { "id": 4, "tasks": ["3.3"] },
    { "id": 5, "tasks": ["3.4", "4.1"] },
    { "id": 6, "tasks": ["4.2"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.1"] },
    { "id": 9, "tasks": ["6.2"] },
    { "id": 10, "tasks": ["6.3", "7.1"] },
    { "id": 11, "tasks": ["7.2"] },
    { "id": 12, "tasks": ["7.3"] },
    { "id": 13, "tasks": ["8"] },
    { "id": 14, "tasks": ["9.1"] },
    { "id": 15, "tasks": ["9.2"] },
    { "id": 16, "tasks": ["9.3", "10.1"] },
    { "id": 17, "tasks": ["10.2", "10.3", "11.1"] },
    { "id": 18, "tasks": ["10.4"] },
    { "id": 19, "tasks": ["11.2"] },
    { "id": 20, "tasks": ["11.3", "12.1"] },
    { "id": 21, "tasks": ["12.2"] },
    { "id": 22, "tasks": ["12.3", "13.1", "13.2"] },
    { "id": 23, "tasks": ["13.3"] },
    { "id": 24, "tasks": ["14"] },
    { "id": 25, "tasks": ["15.1"] },
    { "id": 26, "tasks": ["15.2"] },
    { "id": 27, "tasks": ["15.3", "16.1"] },
    { "id": 28, "tasks": ["16.2"] },
    { "id": 29, "tasks": ["17"] },
    { "id": 30, "tasks": ["18.1", "18.2"] },
    { "id": 31, "tasks": ["18.3", "18.4", "18.5", "18.6", "18.7", "18.8"] },
    { "id": 32, "tasks": ["19.1"] },
    { "id": 33, "tasks": ["19.2", "19.3", "19.4", "19.5"] },
    { "id": 34, "tasks": ["20"] }
  ]
}
```
