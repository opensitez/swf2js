# Implementation Plan: SWF-to-Browser Transpiler (swoof)

## Overview

Static transpiler that reads `.swf` binary files and emits self-contained HTML5 + ES2020 bundles.
Pipeline: **Parse → Decode → Transpile → Assemble → Emit**.
Binary name: `swf2js`. Browser runtime: `swoof.js` (swflib IIFE) + `bundle.js` (SWF-specific bundle).

---

## Tasks

### 1. Project scaffold

- [x] 1.1 Initialise package.json with ES module config (`"type":"module"`), `bin.swf2js`, and all dependencies: vitest, fast-check, acorn, lzma-js, esbuild
  - Set up directory tree matching the design module layout
  - Configure vitest for unit tests and a separate integration config
  - _Requirements: 12.1_

---

### 2. SWF binary parser

- [x] 2.1 Implement `src/parser/bit-reader.js` — `readUB`, `readSB`, `readFB`, `RECT`, `Matrix`, `RGB`/`RGBA`
  - _Requirements: 1.1_

- [x] 2.2 Implement `src/parser/decompressor.js` — FWS passthrough, CWS (zlib via Node `zlib`), ZWS (LZMA via `lzma-js`)
  - _Requirements: 1.2, 1.3, 1.4_

- [x] 2.3 Implement `src/parser/swf-parser.js` — `parse(bytes) → { doc, diagnostics }`
  - Header fields: signature, version, fileLength, frameSize, frameRate, frameCount
  - Tag boundary loop with long-form tag header support
  - Version-out-of-range warning; tag boundary overrun error + skip
  - All 27 corpus SWFs parse without unhandled exceptions
  - _Requirements: 1.1–1.8_

---

### 3. Tag decoder

- [x] 3.1 Define `src/decoder/tag-types.js` — TAG constants and JSDoc typedefs for all tag shapes
  - _Requirements: 2.1, 2.2_

- [x] 3.2 Implement `src/decoder/symbol-table.js` — `SymbolTable` class (`get`, `set`, `ids`)
  - _Requirements: 2.1_

- [x] 3.3 Implement `src/decoder/shape-decoder.js` — `decodeShape()`, `decodeMorphShape()` for DefineShape 1–4 and DefineMorphShape 1–2
  - All fill styles, line styles, edge records
  - _Requirements: 2.1, 7.7_

- [x] 3.4 Implement `src/decoder/button-decoder.js` — `decodeButton()` for DefineButton 1–2 (hit areas, state records, action bytecode)
  - _Requirements: 2.1_

- [x] 3.5 Implement `src/decoder/tag-decoder.js` — `decode(doc, diag) → { tags, symbolTable }`
  - All Define* character tags registered by character ID
  - All control tags decoded to typed structs
  - Unknown tag codes produce `UnknownTag` + diagnostic warning
  - _Requirements: 2.1–2.4_

---

### 4. Pretty-printer

- [x] 4.1 Implement `src/pretty-printer/pretty-printer.js` — `prettyPrint(doc, symbolTable): string`
  - Header fields, ordered tag list with type name and key fields
  - Character-definition tags include character ID; PlaceObject includes depth, character ID, matrix
  - Wire to `--inspect` CLI flag
  - _Requirements: 3.1–3.3_

---

### 5. AVM1 transpiler

- [x] 5.1 Implement `src/transpiler/avm1/avm1-opcodes.js` — OP constants and `HAS_LENGTH` set
  - _Requirements: 4.2_

- [x] 5.2 Implement `src/transpiler/avm1/avm1-ir.js` — `BasicBlock` typedef, DF2 flags, register preload helpers, IR expression tags
  - _Requirements: 4.4_

- [x] 5.3 Implement `src/transpiler/avm1/avm1-transpiler.js` — Pass 1: bytecode → `BasicBlock` list + `transpileAvm1WithMeta()`
  - All AVM1 opcodes from Requirements 4.2; unsupported opcodes emit JS `throw`
  - Register model: `DefineFunction2` register array → JS local array of declared length
  - _Requirements: 4.1–4.4_

- [x] 5.4 Implement `src/transpiler/avm1/avm1-rewrite.js` — Pass 2: scope-chain simplification, prototype-to-class lifting, `_root` threading
  - _Requirements: 4.5_

- [x] 5.5 Implement `src/transpiler/cfg-structurer.js` — Pass 3 (shared AVM1 + AVM2): CFG → structured ES2020 (`if`/`else`, `while`, `do-while`, `switch`), `switch(_pc)` fallback for irreducible graphs
  - Dominators, post-dominators, natural loop detection
  - _Requirements: 4.6, 5.6_

---

### 6. AVM2 transpiler

- [x] 6.1 Implement `src/transpiler/avm2/abc-reader.js` — full ABC constant pool, methods, classes, bodies per AVM2 spec
  - _Requirements: 5.1_

- [x] 6.2 Implement `src/transpiler/avm2/avm2-transpiler.js` — `transpileAvm2(abcData, diag) → ES6 class declarations`
  - All AVM2 instructions from Requirements 5.2; unsupported instructions emit JS `throw`
  - Multiname → JS property access preserving local-name component
  - AVM2 class hierarchy → ES6 `extends` with equivalent method bodies
  - _Requirements: 5.1–5.6_

- [x] 6.3 Implement `src/runtime/avm2-runtime.js` — class system wiring, multiname resolution, E4X, ByteArray domain memory, `applytype` (Vector.\<T\>)
  - _Requirements: 5.4_

---

### 7. ActionScript coordinator

- [x] 7.1 Implement `src/transpiler/actionscript.js` — `transpileActionScript(tags, diag)` coordinator
  - Iterates decoded tags; dispatches DoAction / DoInitAction → AVM1; DoABC → AVM2
  - Handles clip events and button action bytecode
  - Assembles `CompiledActionScript.fullJs`
  - _Requirements: 4.1, 5.1_

---

### 8. Timeline and display list

- [x] 8.1 Implement `src/transpiler/timeline/display-list.js` — `buildDisplayList()`, `buildSymbolClasses()`, `buildExportAssets()`
  - Processes ShowFrame, PlaceObject 1–3, RemoveObject 1–2, FrameLabel, SetBackgroundColor, SymbolClass, ExportAssets
  - _Requirements: 6.1–6.10_

- [x] 8.2 Implement `src/transpiler/timeline/timeline-codegen.js` — `generateTimelineEngine()`, `serializeTimelineData()`, hit-test, stroke, morph helpers
  - Named anchor publishing to `window.location.hash`
  - Frame-rate scheduling via `requestAnimationFrame`
  - _Requirements: 6.1–6.10_

---

### 9. swflib — Flash API shim

- [x] 9.1 Implement `src/runtime/swflib/display.js`, `graphics.js`, `bitmap.js`, `bitmap-image.js`, `loader.js`
  - `flash.display` package: DisplayObject, DisplayObjectContainer, InteractiveObject, Sprite, MovieClip, Shape, SimpleButton, Bitmap, BitmapData, Loader, LoaderInfo
  - _Requirements: 13.1_

- [x] 9.2 Implement `src/runtime/swflib/events.js`
  - `flash.events` package: EventDispatcher, Event, MouseEvent, KeyboardEvent, TouchEvent, TimerEvent, IOErrorEvent, ProgressEvent, and 15 subclasses
  - _Requirements: 13.2_

- [x] 9.3 Implement `src/runtime/swflib/geom.js`, `matrix3d.js`, `transform.js`, `projection.js`
  - `flash.geom` package: Matrix, Point, Rectangle, ColorTransform, Transform, Vector3D, Matrix3D, PerspectiveProjection
  - _Requirements: 13.3_

- [x] 9.4 Implement `src/runtime/swflib/sound.js`
  - `flash.media` package: Sound, SoundChannel, SoundMixer (with codec registry), SoundTransform, ID3Info
  - MP3 codec handler registered at startup; ADPCM/PCM/Nellymoser/Speex fall back to silent substitute
  - _Requirements: 13.4, 9.3, 9.4_

- [x] 9.5 Implement `src/runtime/swflib/text-field.js`, `text.js`, `text-paint.js`, `glyph-metrics.js`
  - `flash.text` package: TextField, TextFormat, Font, StyleSheet, TextLineMetrics
  - _Requirements: 13.5_

- [x] 9.6 Implement `src/runtime/swflib/filters.js`
  - `flash.filters` package: DropShadowFilter, GlowFilter, BlurFilter, ColorMatrixFilter, ConvolutionFilter, DisplacementMapFilter, BevelFilter, GradientBevelFilter, GradientGlowFilter, BitmapFilter base
  - _Requirements: 13.6_

- [x] 9.7 Implement `src/runtime/swflib/bytearray.js`, `dictionary.js`, `system.js`
  - `flash.utils`: ByteArray, Dictionary, Timer
  - `flash.system`: Capabilities, System, Security, ExternalInterface, ApplicationDomain
  - `flash.net`: URLLoader, URLRequest, LocalConnection, SharedObject, Socket
  - _Requirements: 13.7, 13.8, 13.9_

- [x] 9.8 Implement `src/runtime/swflib/stage.js`, `stage-ref.js`, `context-menu.js`
  - `flash.ui`: ContextMenu, Keyboard, Mouse, Multitouch; AVM1 global stubs: Key, Mouse (AS2), Stage, Color, MovieClipLoader, Sound (AS2), TextField (AS2), XML (AS2)
  - _Requirements: 13.10, 13.12_

- [x] 9.9 Implement `src/runtime/swflib/xml.js`
  - `flash.xml` package: XML, XMLList, XMLDocument; AS3 E4X operators (`..`, `@`, `.*`)
  - _Requirements: 13.11_

- [x] 9.10 Implement `src/runtime/swflib/render.js`
  - Canvas 2D renderer: shapes, gradients (linear, radial, focal), bitmap fills, morph shape interpolation, color transforms, masks (clip depth), all nine filters, 2D/3D transforms
  - _Requirements: 7.1–7.6_

- [x] 9.11 Implement `src/runtime/swflib/input.js`, `pointer-bridge.js`, `sprite-drag.js`, `cursor-flag.js`, `inherit.js`, `marks.js`, `host.js`
  - Input routing, mouse/touch bridge, startDrag/stopDrag, cursor management, AVM1 prototype chain helpers, internal type marks
  - _Requirements: 13.1_

- [x] 9.12 Implement `src/runtime/swflib/flash.js`, `builtins.js`, `assemble.js`
  - `flashPackageTree()` wires full `flash.*` tree onto `globalThis`
  - `assembleSwflibSource()` runs esbuild synchronously → `swoof.js` IIFE
  - _Requirements: 13.13, 13.14_

---

### 10. Movie runtime

- [x] 10.1 Implement `src/runtime/movie-runtime.js` — `installMovieRuntime()`: `mountMovie()` lifecycle, asset loading, document class boot, scene navigation with named URL-hash anchors
  - _Requirements: 6.1, 6.10, 11.5_

- [x] 10.2 Implement `src/runtime/embedded-movie-runtime.js` — `createEmbeddedMovieRuntime()`
  - _Requirements: 14.1–14.5_

- [x] 10.3 Implement `src/runtime/index.js` — re-exports `SWFLIB_SOURCE`, `AVM1_*` and `AVM2_*` stubs/bootstraps
  - _Requirements: 4.5, 5.4_

---

### 11. Emitter

- [x] 11.1 Implement `src/emitter/asset-encoder.js` — JPEG fix, PNG from RGBA, sound segment reconstruction, base64/data-URI helpers
  - Bitmap assets written as PNG or JPEG with optional companion alpha PNG
  - MP3 audio assets written to `assets/`; non-MP3 codecs produce silent substitute + structured warning
  - _Requirements: 8.1–8.4, 9.1–9.5_

- [x] 11.2 Implement `src/emitter/font-encoder.js` — SWF glyph paths → browser FontFace-compatible WOFF/TTF bytes
  - DefineFont4 raw bytes passed through directly
  - _Requirements: 10.4, 10.5_

- [x] 11.3 Implement `src/emitter/timeline-data-codec.js` — `encodeTimelineDataScript()`, `openPackedTimeline()`
  - Plain JSON mode and gzip-packed base64 mode (--pack-timeline / --plain-timeline)
  - _Requirements: 6.9_

- [x] 11.4 Implement `src/emitter/embedded-swf.js` — `embeddedSwfFactorySource()`, `companionSwfKey()`
  - _Requirements: 14.1–14.5_

- [x] 11.5 Implement `src/emitter/bundle-emitter.js` — `emit()` orchestrator
  - Writes `index.html` (canvas sized to stage, correct background color, aspect-ratio scaling, ordered `<script>` tags)
  - Writes `swoof.js`, `bundle.js` (four sections: movie descriptor, timeline data, ActionScript, installer), `assets/`
  - Basename collision resolution via `usedNames` Set (`_2`, `_3`, …)
  - Embedded and companion SWF registration
  - _Requirements: 11.1–11.9, 14.1–14.5_

---

### 12. CLI

- [x] 12.1 Implement `src/cli.js`
  - Positional `.swf` arguments (glob patterns supported)
  - `--output-dir`, `--verbose`, `--warn-unknown`, `--version`, `--inspect`, `--actionscript`, `--swoof file|split`, `--pack-timeline`, `--plain-timeline`, `--omit-embedded-swf-bytes`, `--companion-swf`, `--blank-companion-swf`
  - Per-file error collection; exit code 0 (all ok) / 1 (any failure)
  - _Requirements: 12.1–12.7_

---

### 13. Demos

- [x] 13.1 Produce seven working demo bundles: lane-relay, neon-grid, relic-match, signal-sequence, swoof-intro, target-circuit, vesper-patrol
  - Each opens in a modern browser and plays without errors
  - _Requirements: 11.1–11.9_

---

### 14. Unit and integration test suite

- [x] 14.1 Write 150+ unit tests covering: swf-parser.js, tag-decoder.js, pretty-printer.js, avm1-transpiler.js, cfg-structurer.js, avm2-transpiler.js, bundle-emitter.js
  - _Requirements: 1.1–1.8, 2.1–2.4, 3.1–3.3, 4.1–4.7, 5.1–5.7, 11.8_

---

### 15. Test coverage gaps

- [ ] 15.1 Fix failing tests — run `npm test` and get the full suite to green
  - Diagnose each failing test; fix the implementation or the test fixture as appropriate
  - All tests in `src/__tests__/` must pass before marking complete
  - _Requirements: 1.1–14 (all)_

- [ ] 15.2 Update integration corpus test runner
  - Edit `src/__tests__/integration/corpus.test.js` to reference current demo SWFs under `demos/`
  - Assert that every emitted `bundle.js` parses without syntax errors under acorn (ES2020)
  - Assert that every emitted `index.html` contains a `<canvas>` sized to the SWF stage
  - _Requirements: 1.8, 2.4, 11.8_

- [ ]* 15.3 Verify property-based tests P1–P10 exist and pass
  - Confirm fast-check tests exist for all ten properties listed in design.md
  - Each test tagged with `// Feature: swf-to-browser-transpiler, Property <N>: ...`
  - Run `npm test` and confirm all ten pass with ≥ 100 runs each
  - _Requirements: 2.1, 4.4, 4.7, 5.4, 5.5, 5.7, 6.9, 9.6, 11.8, 13.1_

---

### 16. Audio codec completeness

- [ ]* 16.1 Nellymoser decoder — replace silent substitute in `swflib/sound.js`
  - Implement a pure-JS Nellymoser 8 kHz decoder (or integrate an existing MIT/BSD library)
  - Register the handler via `SoundMixer.registerCodec(6, handler)`
  - Add a unit test: decoded output is a non-silent `AudioBuffer`
  - _Requirements: 9.2, 9.5_

- [ ]* 16.2 Speex decoder — replace silent substitute in `swflib/sound.js`
  - Implement or integrate a pure-JS Speex narrowband decoder
  - Register via `SoundMixer.registerCodec(11, handler)`
  - Add a unit test: decoded output is a non-silent `AudioBuffer`
  - _Requirements: 9.2, 9.5_

- [ ]* 16.3 ADPCM decoder — replace silent substitute in `swflib/sound.js`
  - Implement SWF ADPCM (IMA-style, 2–5 bit) decoder
  - Register via `SoundMixer.registerCodec(1, handler)`
  - Add a unit test: decoded output is a non-silent `AudioBuffer`
  - _Requirements: 9.2, 9.5_

---

### 17. swflib API gaps

- [ ] 17.1 Complete `flash.text.engine` (FTE) implementation
  - Implement `TextBlock`, `TextLine`, `ElementFormat`, `ContentElement` per failing tests: `flash-text-engine-content.test.js`, `flash-text-engine-format.test.js`, `flash-text-engine-line.test.js`
  - Wire into `src/runtime/swflib/text.js`
  - _Requirements: 13.5_

- [ ] 17.2 Fix `flash.net.URLLoader` HTTP status events
  - Diagnose failure in `urlloader-http-status.test.js`
  - Emit `HTTPStatusEvent.HTTP_STATUS` on response with correct `status` property
  - _Requirements: 13.8_

- [ ]* 17.3 Implement `Sound.extract()`
  - Write decoded PCM samples into a `ByteArray` as described in AS3 `flash.media.Sound` API
  - Fix `sound-extract.test.js`
  - _Requirements: 13.4_

- [ ]* 17.4 Implement Sound ID3 tag parsing
  - Parse ID3v2 frames from MP3 assets; populate `Sound.id3` (`ID3Info`) object
  - Fix `sound-id3.test.js`
  - _Requirements: 13.4_

---

### 18. Polish and documentation

- [ ]* 18.1 Update `README.md`
  - Architecture overview, installation (`npm install -g swf2js`), usage examples, demo instructions, known limitations
  - _Requirements: 12.1_

- [ ]* 18.2 Update `HANDOFF.md`
  - Current implementation state, remaining gaps, notes for next contributors
  - Archive or supersede previous handoff content

- [ ]* 18.3 Publish to npm as `swf2js`
  - Verify `package.json` `name`, `version`, `bin`, `files`, and `license` fields are correct
  - Run `npm publish --dry-run`; resolve any packaging issues; publish

---

## Notes

- Tasks marked with `*` are optional and can be deferred for a faster path to production.
- All remaining required tasks (15.1, 15.2, 17.1, 17.2) must pass before the project can be considered complete.
- Property tests (15.3) validate universal correctness properties from the design document; they complement unit tests rather than replace them.
- Audio codec tasks (16.1–16.3) are optional because the pipeline already substitutes silent assets and logs a structured warning, satisfying Requirements 9.2 and 9.5.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["15.1"] },
    { "id": 1, "tasks": ["15.2", "17.1", "17.2"] },
    { "id": 2, "tasks": ["15.3", "17.3", "17.4"] },
    { "id": 3, "tasks": ["16.1", "16.2", "16.3"] },
    { "id": 4, "tasks": ["18.1", "18.2"] },
    { "id": 5, "tasks": ["18.3"] }
  ]
}
```
