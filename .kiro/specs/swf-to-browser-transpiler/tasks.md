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

- [x] 2.1 Implement `swf2js/parser/bit-reader.js` — `readUB`, `readSB`, `readFB`, `RECT`, `Matrix`, `RGB`/`RGBA`
  - _Requirements: 1.1_

- [x] 2.2 Implement `swf2js/parser/decompressor.js` — FWS passthrough, CWS (zlib via Node `zlib`), ZWS (LZMA via `lzma-js`)
  - _Requirements: 1.2, 1.3, 1.4_

- [x] 2.3 Implement `swf2js/parser/swf-parser.js` — `parse(bytes) → { doc, diagnostics }`
  - Header fields: signature, version, fileLength, frameSize, frameRate, frameCount
  - Tag boundary loop with long-form tag header support
  - Version-out-of-range warning; tag boundary overrun error + skip
  - All 27 corpus SWFs parse without unhandled exceptions
  - _Requirements: 1.1–1.8_

---

### 3. Tag decoder

- [x] 3.1 Define `swf2js/decoder/tag-types.js` — TAG constants and JSDoc typedefs for all tag shapes
  - _Requirements: 2.1, 2.2_

- [x] 3.2 Implement `swf2js/decoder/symbol-table.js` — `SymbolTable` class (`get`, `set`, `ids`)
  - _Requirements: 2.1_

- [x] 3.3 Implement `swf2js/decoder/shape-decoder.js` — `decodeShape()`, `decodeMorphShape()` for DefineShape 1–4 and DefineMorphShape 1–2
  - All fill styles, line styles, edge records
  - _Requirements: 2.1, 7.7_

- [x] 3.4 Implement `swf2js/decoder/button-decoder.js` — `decodeButton()` for DefineButton 1–2 (hit areas, state records, action bytecode)
  - _Requirements: 2.1_

- [x] 3.5 Implement `swf2js/decoder/tag-decoder.js` — `decode(doc, diag) → { tags, symbolTable }`
  - All Define* character tags registered by character ID
  - All control tags decoded to typed structs
  - Unknown tag codes produce `UnknownTag` + diagnostic warning
  - _Requirements: 2.1–2.4_

---

### 4. Pretty-printer

- [x] 4.1 Implement `swf2js/pretty-printer/pretty-printer.js` — `prettyPrint(doc, symbolTable): string`
  - Header fields, ordered tag list with type name and key fields
  - Character-definition tags include character ID; PlaceObject includes depth, character ID, matrix
  - Wire to `--inspect` CLI flag
  - _Requirements: 3.1–3.3_

---

### 5. AVM1 transpiler

- [x] 5.1 Implement `swf2js/transpiler/avm1/avm1-opcodes.js` — OP constants and `HAS_LENGTH` set
  - _Requirements: 4.2_

- [x] 5.2 Implement `swf2js/transpiler/avm1/avm1-ir.js` — `BasicBlock` typedef, DF2 flags, register preload helpers, IR expression tags
  - _Requirements: 4.4_

- [x] 5.3 Implement `swf2js/transpiler/avm1/avm1-transpiler.js` — Pass 1: bytecode → `BasicBlock` list + `transpileAvm1WithMeta()`
  - All AVM1 opcodes from Requirements 4.2; unsupported opcodes emit JS `throw`
  - Register model: `DefineFunction2` register array → JS local array of declared length
  - _Requirements: 4.1–4.4_

- [x] 5.4 Implement `swf2js/transpiler/avm1/avm1-rewrite.js` — Pass 2: scope-chain simplification, prototype-to-class lifting, `_root` threading
  - _Requirements: 4.5_

- [x] 5.5 Implement `swf2js/transpiler/cfg-structurer.js` — Pass 3 (shared AVM1 + AVM2): CFG → structured ES2020 (`if`/`else`, `while`, `do-while`, `switch`), `switch(_pc)` fallback for irreducible graphs
  - Dominators, post-dominators, natural loop detection
  - _Requirements: 4.6, 5.6_

---

### 6. AVM2 transpiler

- [x] 6.1 Implement `swf2js/transpiler/avm2/abc-reader.js` — full ABC constant pool, methods, classes, bodies per AVM2 spec
  - _Requirements: 5.1_

- [x] 6.2 Implement `swf2js/transpiler/avm2/avm2-transpiler.js` — `transpileAvm2(abcData, diag) → ES6 class declarations`
  - All AVM2 instructions from Requirements 5.2; unsupported instructions emit JS `throw`
  - Multiname → JS property access preserving local-name component
  - AVM2 class hierarchy → ES6 `extends` with equivalent method bodies
  - _Requirements: 5.1–5.6_

- [x] 6.3 Implement `swf2js/runtime/avm2-runtime.js` — class system wiring, multiname resolution, E4X, ByteArray domain memory, `applytype` (Vector.\<T\>)
  - _Requirements: 5.4_

---

### 7. ActionScript coordinator

- [x] 7.1 Implement `swf2js/transpiler/actionscript.js` — `transpileActionScript(tags, diag)` coordinator
  - Iterates decoded tags; dispatches DoAction / DoInitAction → AVM1; DoABC → AVM2
  - Handles clip events and button action bytecode
  - Assembles `CompiledActionScript.fullJs`
  - _Requirements: 4.1, 5.1_

---

### 8. Timeline and display list

- [x] 8.1 Implement `swf2js/transpiler/timeline/display-list.js` — `buildDisplayList()`, `buildSymbolClasses()`, `buildExportAssets()`
  - Processes ShowFrame, PlaceObject 1–3, RemoveObject 1–2, FrameLabel, SetBackgroundColor, SymbolClass, ExportAssets
  - _Requirements: 6.1–6.10_

- [x] 8.2 Implement `swf2js/transpiler/timeline/timeline-codegen.js` — `generateTimelineEngine()`, `serializeTimelineData()`, hit-test, stroke, morph helpers
  - Named anchor publishing to `window.location.hash`
  - Frame-rate scheduling via `requestAnimationFrame`
  - _Requirements: 6.1–6.10_

---

### 9. swflib — Flash API shim

- [x] 9.1 Implement `swf2js/runtime/swflib/display.js`, `graphics.js`, `bitmap.js`, `bitmap-image.js`, `loader.js`
  - `flash.display` package: DisplayObject, DisplayObjectContainer, InteractiveObject, Sprite, MovieClip, Shape, SimpleButton, Bitmap, BitmapData, Loader, LoaderInfo
  - _Requirements: 13.1_

- [x] 9.2 Implement `swf2js/runtime/swflib/events.js`
  - `flash.events` package: EventDispatcher, Event, MouseEvent, KeyboardEvent, TouchEvent, TimerEvent, IOErrorEvent, ProgressEvent, and 15 subclasses
  - _Requirements: 13.2_

- [x] 9.3 Implement `swf2js/runtime/swflib/geom.js`, `matrix3d.js`, `transform.js`, `projection.js`
  - `flash.geom` package: Matrix, Point, Rectangle, ColorTransform, Transform, Vector3D, Matrix3D, PerspectiveProjection
  - _Requirements: 13.3_

- [x] 9.4 Implement `swf2js/runtime/swflib/sound.js`
  - `flash.media` package: Sound, SoundChannel, SoundMixer (with codec registry), SoundTransform, ID3Info
  - MP3 codec handler registered at startup; ADPCM/PCM/Nellymoser/Speex fall back to silent substitute
  - _Requirements: 13.4, 9.3, 9.4_

- [x] 9.5 Implement `swf2js/runtime/swflib/text-field.js`, `text.js`, `text-paint.js`, `glyph-metrics.js`
  - `flash.text` package: TextField, TextFormat, Font, StyleSheet, TextLineMetrics
  - _Requirements: 13.5_

- [x] 9.6 Implement `swf2js/runtime/swflib/filters.js`
  - `flash.filters` package: DropShadowFilter, GlowFilter, BlurFilter, ColorMatrixFilter, ConvolutionFilter, DisplacementMapFilter, BevelFilter, GradientBevelFilter, GradientGlowFilter, BitmapFilter base
  - _Requirements: 13.6_

- [x] 9.7 Implement `swf2js/runtime/swflib/bytearray.js`, `dictionary.js`, `system.js`
  - `flash.utils`: ByteArray, Dictionary, Timer
  - `flash.system`: Capabilities, System, Security, ExternalInterface, ApplicationDomain
  - `flash.net`: URLLoader, URLRequest, LocalConnection, SharedObject, Socket
  - _Requirements: 13.7, 13.8, 13.9_

- [x] 9.8 Implement `swf2js/runtime/swflib/stage.js`, `stage-ref.js`, `context-menu.js`
  - `flash.ui`: ContextMenu, Keyboard, Mouse, Multitouch; AVM1 global stubs: Key, Mouse (AS2), Stage, Color, MovieClipLoader, Sound (AS2), TextField (AS2), XML (AS2)
  - _Requirements: 13.10, 13.12_

- [x] 9.9 Implement `swf2js/runtime/swflib/xml.js`
  - `flash.xml` package: XML, XMLList, XMLDocument; AS3 E4X operators (`..`, `@`, `.*`)
  - _Requirements: 13.11_

- [x] 9.10 Implement `swf2js/runtime/swflib/render.js`
  - Canvas 2D renderer: shapes, gradients (linear, radial, focal), bitmap fills, morph shape interpolation, color transforms, masks (clip depth), all nine filters, 2D/3D transforms
  - _Requirements: 7.1–7.6_

- [x] 9.11 Implement `swf2js/runtime/swflib/input.js`, `pointer-bridge.js`, `sprite-drag.js`, `cursor-flag.js`, `inherit.js`, `marks.js`, `host.js`
  - Input routing, mouse/touch bridge, startDrag/stopDrag, cursor management, AVM1 prototype chain helpers, internal type marks
  - _Requirements: 13.1_

- [x] 9.12 Implement `swf2js/runtime/swflib/flash.js`, `builtins.js`, `assemble.js`
  - `flashPackageTree()` wires full `flash.*` tree onto `globalThis`
  - `assembleSwflibSource()` runs esbuild synchronously → `swoof.js` IIFE
  - _Requirements: 13.13, 13.14_

---

### 10. Movie runtime

- [x] 10.1 Implement `swf2js/runtime/movie-runtime.js` — `installMovieRuntime()`: `mountMovie()` lifecycle, asset loading, document class boot, scene navigation with named URL-hash anchors
  - _Requirements: 6.1, 6.10, 11.5_

- [x] 10.2 Implement `swf2js/runtime/embedded-movie-runtime.js` — `createEmbeddedMovieRuntime()`
  - _Requirements: 14.1–14.5_

- [x] 10.3 Implement `swf2js/runtime/index.js` — re-exports `SWFLIB_SOURCE`, `AVM1_*` and `AVM2_*` stubs/bootstraps
  - _Requirements: 4.5, 5.4_

---

### 11. Emitter

- [x] 11.1 Implement `swf2js/emitter/asset-encoder.js` — JPEG fix, PNG from RGBA, sound segment reconstruction, base64/data-URI helpers
  - Bitmap assets written as PNG or JPEG with optional companion alpha PNG
  - MP3 audio assets written to `assets/`; non-MP3 codecs produce silent substitute + structured warning
  - _Requirements: 8.1–8.4, 9.1–9.5_

- [x] 11.2 Implement `swf2js/emitter/font-encoder.js` — SWF glyph paths → browser FontFace-compatible WOFF/TTF bytes
  - DefineFont4 raw bytes passed through directly
  - _Requirements: 10.4, 10.5_

- [x] 11.3 Implement `swf2js/emitter/timeline-data-codec.js` — `encodeTimelineDataScript()`, `openPackedTimeline()`
  - Plain JSON mode and gzip-packed base64 mode (--pack-timeline / --plain-timeline)
  - _Requirements: 6.9_

- [x] 11.4 Implement `swf2js/emitter/embedded-swf.js` — `embeddedSwfFactorySource()`, `companionSwfKey()`
  - _Requirements: 14.1–14.5_

- [x] 11.5 Implement `swf2js/emitter/bundle-emitter.js` — `emit()` orchestrator
  - Writes `index.html` (canvas sized to stage, correct background color, aspect-ratio scaling, ordered `<script>` tags)
  - Writes `swoof.js`, `bundle.js` (four sections: movie descriptor, timeline data, ActionScript, installer), `assets/`
  - Basename collision resolution via `usedNames` Set (`_2`, `_3`, …)
  - Embedded and companion SWF registration
  - _Requirements: 11.1–11.9, 14.1–14.5_

---

### 12. CLI

- [x] 12.1 Implement `swf2js/cli.js`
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

- [x] 14.2 Audio codec completeness — MP3, ADPCM, PCM event sounds and SoundStream; Nellymoser and Speex via FFmpeg when available; Sound.extract(); ID3 tag parsing; SoundMixer spectrum and transform
  - All audio tests pass: sound-extract, sound-id3, nellymoser-audio, speex-audio, sound-load, sound-envelope, sound-transform, sound-mixer-spectrum, sound-avm1-stop, embedded-timeline-audio, embedded-script-audio, sound-stream-sprite
  - _Requirements: 9.1–9.6_

- [x] 14.3 flash.text.engine (FTE) — TextBlock, TextLine, ElementFormat, ContentElement, SpanElement implemented
  - All FTE tests pass: flash-text-engine-content, flash-text-engine-format, flash-text-engine-line
  - _Requirements: 13.5_

- [x] 14.4 URLLoader HTTP status events — HTTPStatusEvent.HTTP_STATUS dispatched with correct status integer
  - _Requirements: 13.8_

- [x] 14.5 Scene navigation — nextScene/prevScene, scene-local goto, AS2/AS3 argument normalization, named URL-hash anchors
  - All scene and anchor tests pass: timeline-scenes (56 tests), timeline-named-anchor (8 tests)
  - _Requirements: 6.11, 6.12_

- [x] 14.6 Event system completeness — event priority ordering, weak listeners, willTrigger, Stage.focus routing, tab focus
  - _Requirements: 13.2_

---

### 15. Fix the 9 failing tests (required)

- [ ] 15.1 AVM1 CLIP action `onKeyPress` key-code binding
  - When a PlaceObject clip-event record uses the CLIP action type to register a key-press handler, attach the decoded key code to the placed instance as a `_swoofKeyPressHandlers` entry at decode/transpile time
  - Fixes 1 test in `avm1-key-events.test.js`
  - _Requirements: 4.1, 4.2_

- [ ] 15.2 Script-drawn AVM1 control pointer picking through depth and geometry
  - When a script-drawn MovieClip (via `createEmptyMovieClip` + drawing API) is used as a pointer target, hit testing must use the drawn path geometry and depth order rather than the axis-aligned bounding-box fallback
  - Fixes 1 test in `avm1-clip-actions.test.js`
  - _Requirements: 4.5, 6.2_

- [ ] 15.3 AVM1 dynamic clip lifecycle through the full `emit()` pipeline
  - When `emit()` processes an AVM1 movie that uses `createEmptyMovieClip` to build its display list, the resulting bundle must mount the clips correctly and route pointer input to them
  - Fixes 2 tests in `avm1-checkers-gameplay.test.js`
  - _Requirements: 4.5, 11.3_

- [ ] 15.4 MorphShape live bounds and hit-test geometry at non-zero ratios
  - Compatible morph contours with different segment counts resampled to a shared topology must produce correct live bounds and hit-test results at all intermediate ratio values
  - Fixes 1 test in `morph-topology.test.js`
  - _Requirements: 7.4_

- [ ] 15.5 `AntiAliasType` and `GridFitType` as plain string-constant objects
  - `flash.text.AntiAliasType` and `flash.text.GridFitType` must be plain objects with string values (e.g. `{ NORMAL: 'normal', ADVANCED: 'advanced' }`) not constructor functions
  - Fixes part of 3 tests in `textfield-programmatic-overlay.test.js`
  - _Requirements: 13.5_

- [ ] 15.6 `CSMTextSettings` data accessible on `EditText` characters before first paint
  - Decoded CSMTextSettings (renderer mode, grid fit, thickness, sharpness) must be linked to the matching EditText character symbol and readable before the field is first painted
  - Fixes remainder of 3 tests in `textfield-programmatic-overlay.test.js`
  - _Requirements: 10.1, 13.5_

- [ ] 15.7 DefineScalingGrid width/height setters on script-created sprite instances
  - When a script assigns `width` or `height` to a SymbolClass sprite instance that references a `DefineScalingGrid` rect, compute the nine-slice geometry from the sprite's local authored bounds and apply slice-preserving scale
  - Currently works for authored placements; failing for script-created instances
  - Fixes 2 tests in `scaling-grid.test.js`
  - _Requirements: 6.3, 13.1_

---

### 16. Visual fidelity gaps (optional — no failing tests)

- [ ]* 16.1 Nested and bitmap-alpha mask compositing
  - Nested masks (a mask applied to a clip that is itself masked) fall back to the outer mask only; implement full recursive mask composition
  - Bitmap-alpha stencil coverage is incomplete for local-file origins; complete the pixel-coverage path
  - _Requirements: 7.6_

- [ ]* 16.2 Scaling-grid edge cases
  - Rotation or skew applied to a grid-scaled sprite falls back to ordinary affine scaling; implement nine-slice slicing under rotated/skewed parent transforms
  - Shrinking a grid sprite below its authored corner sizes is unsupported; implement clamping
  - _Requirements: 7.5_

- [ ]* 16.3 CSM grid fitting — apply glyph pixel snapping
  - `DefineFontAlignZones` per-glyph alignment coordinates are decoded and stored; apply them to Canvas glyph rendering
  - _Requirements: 10.1_

- [ ]* 16.4 Flash-exact rasterization
  - Curve controls, stroke envelopes under shear, and conic approximations are currently approximate
  - _Requirements: 7.1, 7.3_

---

### 17. Display list and input gaps (optional — no failing tests)

- [ ]* 17.1 AS3 3D rotation projection
  - `rotationX` and `rotationY` are stored and readable; implement perspective projection for authored subtrees and propagate the 3D transform through pointer hit geometry
  - _Requirements: 6.3_

- [ ]* 17.2 Exact nested Flash lifecycle event ordering
  - `FRAME_CONSTRUCTED`, `exitFrame`, `addedToStage`, `removedFromStage` must fire in the precise Flash-specified order across deeply nested timelines during simultaneous placements and removals
  - _Requirements: 6.12_

- [ ]* 17.3 Touch event full property set
  - Touch delivery works via pointer mapping; implement full `touchPointID`, `isPrimaryTouchPoint`, pressure, and size properties; `Multitouch.inputMode = TOUCH_POINT` multi-finger tracking
  - _Requirements: 13.10_

---

### 18. Integration test runner (required)

- [ ] 18.1 Update integration corpus test runner
  - Edit `swf2js/__tests__/integration/corpus.test.js` to reference current demo SWFs under `demos/`
  - Assert every emitted `bundle.js` parses without syntax errors under acorn (ES2020)
  - Assert every emitted `index.html` contains a `<canvas>` sized to the SWF stage dimensions
  - _Requirements: 1.8, 2.4, 11.8_

---

### 19. Release (optional)

- [ ]* 19.1 Update README.md — architecture overview, installation, usage examples, demo instructions, known limitations
  - _Requirements: 12.1_

- [ ]* 19.2 Publish to npm as `swf2js` — verify `package.json` fields, run `npm publish --dry-run`, publish
  - _Requirements: 12.1_

---

## Notes

- **Test suite: 1312 passing / 9 failing / 1321 total across 153 test files.**
- Required remaining tasks: 15.1–15.7 (fix 9 failing tests) and 18.1 (corpus runner update).
- All other remaining tasks are optional — visual fidelity improvements and release polish.
- Tasks 14.2–14.6 record recently completed work verified by passing tests.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["15.1", "15.2", "15.3", "15.4", "15.5", "15.6", "15.7"] },
    { "id": 1, "tasks": ["18.1"] },
    { "id": 2, "tasks": ["16.1", "16.2", "16.3", "16.4", "17.1", "17.2", "17.3"] },
    { "id": 3, "tasks": ["19.1"] },
    { "id": 4, "tasks": ["19.2"] }
  ]
}
```
