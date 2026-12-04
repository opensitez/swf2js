# Requirements Document

## Introduction

swoof (binary name: `swf2js`) is a SWF-to-browser transpiler built for the Kiroween competition. It reads compiled `.swf` binary files and produces self-contained HTML5 + ES2020 bundles that run in any modern browser with no Flash plugin or runtime dependency.

The pipeline is strictly one-way: **Parse → Decode → Transpile → Assemble → Emit**. No round-trip back to SWF binary is supported or required.

Each output bundle consists of two JavaScript files loaded in sequence:

1. **`swoof.js`** — the swflib Flash API shim, assembled by esbuild from `swooflib/`. It implements the `flash.*` package surface that transpiled ActionScript calls at runtime.
2. **`bundle.js`** — SWF-specific: serialized timeline data, embedded assets (or references to the `assets/` folder), transpiled ActionScript code, and the installer that wires everything to the shared runtime.

The primary test corpus is a collection of classic Flash games located in `/Users/youness/swoof/Swf/`. Demos in `demos/` (lane-relay, neon-grid, relic-match, signal-sequence, swoof-intro, target-circuit, vesper-patrol) serve as acceptance targets.

---

## Glossary

- **Transpiler**: The swoof command-line tool (`swf2js`) that reads one or more `.swf` files and writes HTML+JS output bundles.
- **SWF**: The compiled Shockwave Flash binary format defined in the SWF File Format Specification (SWF-19).
- **SWF_Parser**: The component responsible for reading SWF binary data and producing an in-memory SWF document model.
- **Tag**: A self-describing binary record inside an SWF file carrying graphics, shapes, sounds, bytecode, and control data.
- **Tag_Decoder**: The component that maps each Tag type code to a typed, decoded structure.
- **Shape_Decoder**: The component (`swf2js/decoder/shape-decoder.js`) that fully decodes SWF shape records — all fill styles, line styles, edge records, and morph shape pairs — into typed geometry structures.
- **Button_Decoder**: The component (`swf2js/decoder/button-decoder.js`) that fully decodes DefineButton 1–2 tags, including hit areas, state records, and button action bytecode.
- **AVM1**: ActionScript Virtual Machine 1, used by SWF versions 1–8 (AS2 and earlier).
- **AVM2**: ActionScript Virtual Machine 2, used by SWF versions 9+ (AS3).
- **AVM1_Transpiler**: The component (`swf2js/transpiler/avm1/`) that converts AVM1 bytecode to JavaScript through three passes: bytecode → IR blocks (`avm1-transpiler.js`), IR rewrites (`avm1-rewrite.js`), and CFG structuring (`cfg-structurer.js`).
- **AVM2_Transpiler**: The component (`swf2js/transpiler/avm2/`) that converts AVM2 ABC bytecode to JavaScript, then passes control-flow graphs through the CFG_Structurer.
- **CFG_Structurer**: The component (`swf2js/transpiler/cfg-structurer.js`) that converts a control-flow graph into structured ES2020 constructs (if/else, while, do-while, switch); for irreducible graphs it emits a `switch(_pc)` dispatcher. Shared by both AVM1 and AVM2 transpilers.
- **ActionScript_Coordinator**: The component (`swf2js/transpiler/actionscript.js`) that coordinates all ActionScript transpilation: iterates decoded SWF tags, dispatches DoAction / DoInitAction / DoABC / clip-event / button-action bytecode to the appropriate transpiler, and assembles the final `fullJs` output.
- **Timeline**: The ordered sequence of frames that drives SWF playback, including frame labels, scripts, and display-list mutations.
- **Timeline_Engine**: The runtime installed by swflib (`swf2js/runtime/movie-runtime.js`) that drives frame advancement, executes frame scripts, and manages the display list in the browser.
- **Display_List**: The scene graph maintained per frame, containing placed and transformed display objects.
- **Timeline_Data_Codec**: The component (`swf2js/emitter/movie-data-codec.js`) that serializes the compiled display-list / frame table into either a packed binary format or a plain JS object, written as `movie-data.js` or inlined into `bundle.js`.
- **Sprite**: A SWF MovieClip — a nested timeline that can be placed on the display list.
- **Bitmap**: A raster image embedded in the SWF via DefineBits / DefineBitsLossless tags.
- **Sound**: An audio asset embedded in the SWF via DefineSound / SoundStream tags.
- **Font**: An embedded font defined by DefineFont tags.
- **Font_Encoder**: The component (`swf2js/emitter/font-encoder.js`) that converts SWF glyph paths to browser FontFace-compatible WOFF/TTF bytes written as asset files.
- **Asset_Encoder**: The component (`swf2js/emitter/asset-encoder.js`) that encodes bitmap characters to PNG (with optional separate alpha-channel files) or JPEG, encodes audio assets, reconstructs sound-stream segments, and provides base64/data-URI helpers.
- **Bundle**: The output artifact produced for a single SWF — an HTML file, `swoof.js`, `bundle.js`, and an `assets/` subdirectory.
- **Bundle_Emitter**: The component (`swf2js/emitter/bundle-emitter.js`) that orchestrates asset writing, timeline serialization, ActionScript embedding, and HTML/JS generation into a complete Bundle.
- **Embedded_SWF**: A sub-SWF referenced by a DefineBinaryData character or loaded via `Loader.loadBytes()`. The Bundle_Emitter compiles each one to its own factory script and registers it so the parent movie can instantiate it at runtime.
- **swflib**: The browser-side Flash API shim assembled by esbuild from `swooflib/` into `swoof.js`. Implements the `flash.*` package surface and the shared `mountMovie` / `createTimelineEngine` / `createAvm1Runtime` / `createAvm2Runtime` entry points.
- **Movie_Runtime**: The runtime module (`swf2js/runtime/movie-runtime.js`) installed into swflib that handles asset loading, document class boot, scene navigation with named URL-hash anchors, embedded SWF registration, and the full `mountMovie()` lifecycle.
- **Stage**: The root display surface defined by the SWF header (frame size, frame rate, background color).
- **Symbol_Table**: The in-memory map from SWF character IDs to decoded Tag structures.
- **Pretty_Printer**: The component that serializes the in-memory SWF document model to human-readable text for debugging and inspection.
- **CLI**: The command-line interface entry point of the Transpiler (`swf2js/cli.js`, bin name `swf2js`).

---

## Requirements

### Requirement 1: SWF Binary Parsing

**User Story:** As a developer, I want the Transpiler to parse any valid SWF binary file, so that all subsequent transpilation stages have a complete and accurate document model to work from.

#### Acceptance Criteria

1. WHEN a valid SWF file is provided, THE SWF_Parser SHALL read the SWF header and populate a document model containing: SWF version, frame size (Rect), frame rate, frame count, compression type (uncompressed / zlib / LZMA), and the ordered Tag list.
2. WHEN an SWF file uses zlib compression (CWS signature), THE SWF_Parser SHALL decompress the body before parsing tags.
3. WHEN an SWF file uses LZMA compression (ZWS signature), THE SWF_Parser SHALL decompress the body before parsing tags.
4. WHEN an SWF file uses no compression (FWS signature), THE SWF_Parser SHALL parse the body directly without decompression.
5. WHEN the SWF header declares a version below 1 or above 45, THE SWF_Parser SHALL emit a warning and continue parsing.
6. IF a tag's recorded length exceeds the remaining bytes in the SWF body, THEN THE SWF_Parser SHALL record a parse error for that tag and skip to the next tag boundary.
7. THE SWF_Parser SHALL parse tags for all SWF versions from 1 through 19 (the SWF-19 specification) as defined in the SWF spec.
8. FOR ALL valid SWF files in the test corpus, THE SWF_Parser SHALL complete parsing without an unhandled exception.

### Requirement 2: Tag Decoding

**User Story:** As a developer, I want every SWF tag type decoded into a typed structure, so that transpilation components receive structured data rather than raw bytes.

#### Acceptance Criteria

1. THE Tag_Decoder SHALL decode all Define* character tags (DefineShape 1–4, DefineMorphShape 1–2, DefineBits, DefineBitsJPEG 1–4, DefineBitsLossless 1–2, DefineSound, DefineSprite, DefineFont 1–4, DefineText 1–2, DefineEditText, DefineButton 1–2, DefineVideoStream, DefineBinaryData) into typed structures and register each by character ID in the Symbol_Table.
2. THE Tag_Decoder SHALL decode all control tags (ShowFrame, PlaceObject 1–3, RemoveObject 1–2, DoAction, DoInitAction, DoABC, FrameLabel, SetBackgroundColor, FileAttributes, Metadata, ImportAssets 1–2, ExportAssets, SymbolClass, End) into typed structures.
3. WHEN a tag type code is not recognized, THE Tag_Decoder SHALL store the raw bytes under an `UnknownTag` record and emit a diagnostic warning.
4. FOR ALL SWF files in the test corpus, THE Tag_Decoder SHALL decode every tag without data-boundary violations.

### Requirement 3: SWF Document Pretty-Printing

**User Story:** As a developer, I want to print the parsed SWF document model as human-readable text, so that I can inspect and debug parse output.

#### Acceptance Criteria

1. THE Pretty_Printer SHALL format a parsed SWF document model as indented, human-readable text that lists the header fields and each tag in declaration order with its type name and key fields.
2. WHEN a character-definition tag is printed, THE Pretty_Printer SHALL include the character ID and tag type name.
3. WHEN a PlaceObject tag is printed, THE Pretty_Printer SHALL include the depth, character ID (if present), and matrix values.

### Requirement 4: AVM1 Bytecode Transpilation

**User Story:** As a developer, I want AVM1 bytecode transpiled to JavaScript, so that AS2-era Flash games execute in a modern browser without an interpreter.

#### Acceptance Criteria

1. WHEN a DoAction or DoInitAction tag is encountered, THE AVM1_Transpiler SHALL transpile the contained AVM1 bytecode to a JavaScript function body.
2. THE AVM1_Transpiler SHALL transpile all AVM1 opcodes defined in the SWF-19 specification, including: Push, Pop, Add, Subtract, Multiply, Divide, Equals, LessThan, LogicalAnd, LogicalOr, Not, StringAdd, GetMember, SetMember, GetVariable, SetVariable, DefineLocal, DefineFunction, DefineFunction2, CallFunction, CallMethod, Return, Jump, If, GotoFrame, GotoLabel, Play, Stop, StopSounds, NextFrame, PrevFrame, GetProperty, SetProperty, GetURL, GetURL2, LoadMovie, UnloadMovie, NewObject, Enumerate, Enumerate2, InstanceOf, TypeOf, Delete, Delete2, Cast, Implements, Try, Throw, With, StrictEquals, Greater, StringGreater.
3. WHEN an AVM1 opcode is not in the supported set, THE AVM1_Transpiler SHALL emit a JavaScript `throw` statement with a descriptive message and log a build-time warning.
4. THE AVM1_Transpiler SHALL preserve the AVM1 register model: each function's register array is mapped to a JavaScript local array of the same length.
5. THE AVM1_Transpiler SHALL map AVM1 built-in objects (Math, String, Array, Object, MovieClip, _root, _level0) to JavaScript equivalents or generated stub objects in the emitted output.
6. THE CFG_Structurer SHALL convert AVM1 control-flow graphs to structured ES2020 constructs (if/else, while, do-while, switch), falling back to a `switch(_pc)` dispatcher for irreducible graphs.
7. FOR ALL AVM1 functions, the transpiled JavaScript SHALL accept the same positional arguments and return the same value types as the original AVM1 function for all valid inputs (behavioral equivalence property).

> **Known failing (1 test):** AVM1 `CLIP` action `onKeyPress` binding — when a PlaceObject clip-event record uses the `CLIP` action type to bind a key-press handler, the decoded key code must be attached to the placed instance as a `_swoofKeyPressHandlers` entry. One test (`avm1-key-events`) covers this binding path and currently fails.

### Requirement 5: AVM2 Bytecode Transpilation

**User Story:** As a developer, I want AVM2 (ABC) bytecode transpiled to JavaScript, so that AS3-era Flash games execute in a modern browser without an interpreter.

#### Acceptance Criteria

1. WHEN a DoABC tag is encountered, THE AVM2_Transpiler SHALL parse the embedded ABC block per the AVM2 specification and transpile each method body to a JavaScript function.
2. THE AVM2_Transpiler SHALL transpile all AVM2 instructions defined in the AVM2 specification, including arithmetic (add, subtract, multiply, divide, modulo, negate), comparison (equals, strictequals, lessthan, lessequals, greaterthan, greaterequals), logical (not, bitnot, bitand, bitor, bitxor, lshift, rshift, urshift), stack (push, pop, dup, swap), local variable (getlocal, setlocal), scope (pushscope, popscope, getscopeobject), property access (getproperty, setproperty, getslot, setslot, findpropstrict, findproperty), control flow (jump, iftrue, iffalse, ifeq, ifne, iflt, ifle, ifgt, ifge, ifstricteq, ifstrictne), object creation (newobject, newarray, newactivation, newclass, construct, constructsuper, constructprop, callproperty, callpropvoid, callsuper, callsupervoid), type (coerce, coerce_a, coerce_s, checkfilter, instanceof, istype, istypelate, astype, astypelate, typeof), and return (returnvalue, returnvoid).
3. WHEN an AVM2 instruction is not in the supported set, THE AVM2_Transpiler SHALL emit a JavaScript `throw` statement with a descriptive message and log a build-time warning.
4. THE AVM2_Transpiler SHALL map AVM2 multinames to JavaScript property accesses using the local name component, discarding namespace qualifiers in non-conflicting cases and emitting a warning when a namespace is required for disambiguation.
5. THE AVM2_Transpiler SHALL map the AVM2 class hierarchy (extends, implements) to JavaScript ES6 class declarations with equivalent method bodies.
6. THE CFG_Structurer SHALL convert AVM2 control-flow graphs to structured ES2020 constructs (if/else, while, do-while, switch), falling back to a `switch(_pc)` dispatcher for irreducible graphs.
7. FOR ALL AVM2 methods with pure-function semantics (no I/O, no display-list side effects), the transpiled JavaScript function SHALL return the same value as the original AVM2 method for all valid inputs (behavioral equivalence property).

### Requirement 6: Timeline and Display List

**User Story:** As a developer, I want the SWF timeline and display list faithfully represented in the emitted bundle, so that frame-by-frame animation and MovieClip nesting work correctly in the browser.

#### Acceptance Criteria

1. THE Timeline_Engine SHALL advance frames at the frame rate declared in the SWF header, expressed in frames per second, using `requestAnimationFrame` for scheduling.
2. WHEN a ShowFrame tag is reached during playback, THE Timeline_Engine SHALL commit all pending PlaceObject and RemoveObject mutations to the Display_List and trigger a render pass.
3. WHEN a PlaceObject tag specifies a character ID, THE Timeline_Engine SHALL instantiate the referenced symbol and place it at the given depth with the given transformation matrix and color transform.
4. WHEN a PlaceObject tag specifies no character ID (modify mode), THE Timeline_Engine SHALL update only the transformation matrix and color transform of the existing display object at the given depth.
5. WHEN a RemoveObject tag is encountered, THE Timeline_Engine SHALL remove the display object at the given depth from the Display_List.
6. WHEN a DefineSprite tag defines a Sprite, THE Timeline_Engine SHALL treat the Sprite's internal tag list as an independent nested timeline that runs in sync with the root timeline.
7. WHILE a Sprite is set to stopped, THE Timeline_Engine SHALL hold the Sprite on its current frame and not advance it.
8. THE Timeline_Engine SHALL execute FrameLabel tags and expose frame label strings as named jump targets callable from transpiled ActionScript.
9. THE Timeline_Data_Codec SHALL serialize the compiled frame table and character table into the bundle, either inlined into `bundle.js` or as a separate `movie-data.js` file loaded before `bundle.js`.
10. WHEN a named anchor is declared in a FrameLabel tag, THE Timeline_Engine SHALL publish the anchor name to the browser URL hash fragment when that frame is entered, and SHALL navigate to the matching frame when the page loads with that hash.
11. THE Timeline_Engine SHALL support scene-based navigation: `nextScene()`, `prevScene()`, scene-local goto targets, and normalization of AS2 scene-first vs AS3 frame-first goto arguments so that scripted seeks work correctly across both VM versions.
12. WHEN an explicit seek lands on an offstage frame that contains a linked MovieClip, THE Timeline_Engine SHALL dispatch `FRAME_CONSTRUCTED` to listening display objects after preparing the frame's placed children and before running the frame's scripts.

> **Known partial:** Exact nested Flash event ordering (the precise sequence of `FRAME_CONSTRUCTED`, `exitFrame`, child-added, and child-removed events across deeply nested timelines), negative-depth remapping for unnamed graphic symbols, and AS3 3D rotation projection (`rotationX`/`rotationY` on authored subtrees) are partially implemented in the current version.

> **Known failing (3 tests):** (a) AVM1 script-drawn control pointer picking — when a script-drawn MovieClip is used as a pointer target, hit testing must use the drawn geometry and depth order. One test fails. (b) AVM1 dynamic clip lifecycle via full `emit()` — when `emit()` processes an AVM1 movie using `createEmptyMovieClip`, two tests fail.

### Requirement 7: Shape and Vector Rendering

**User Story:** As a developer, I want SWF vector shapes rendered accurately on the HTML Canvas at runtime, so that game graphics appear correctly without Flash.

#### Acceptance Criteria

1. WHEN a DefineShape (1–4) tag is placed on the Display_List, THE swflib render module SHALL issue Canvas 2D path commands that reproduce the shape's fill and stroke geometry.
2. THE swflib render module SHALL support all SWF fill styles: solid color fills, linear gradient fills, radial gradient fills, focal gradient fills, and clipped bitmap fills.
3. THE swflib render module SHALL support SWF line styles including solid-color strokes with the specified width, cap style, and join style.
4. WHEN a DefineMorphShape tag is placed on the Display_List, THE swflib render module SHALL interpolate between the start and end shape geometry at the ratio specified by the containing PlaceObject tag.
5. WHEN a transformation matrix is applied to a display object, THE swflib render module SHALL apply the equivalent Canvas transform before rendering the object.
6. WHEN a color transform is applied to a display object, THE swflib render module SHALL apply the multiplicative and additive color components via Canvas compositing or pixel manipulation.
7. THE Shape_Decoder SHALL decode all DefineShape 1–4 and DefineMorphShape 1–2 tags into typed geometry structures consumable by the swflib render module at runtime.
8. THE swflib render module SHALL treat the following items as known partial approximations in v1: exact filter-effect bounding-box computation, nested masks and bitmap-alpha stencil masks on `file://` URLs, scaling-grid (DefineScalingGrid) edge cases under rotation or skew or when the instance is shrunk below corner sizes, and Flash-exact curve rasterization under shear transforms.

> **Known partial:** Exact filter bounds, nested bitmap-alpha masks, scaling-grid behaviour under rotation or skew, shrinking a grid sprite below its authored corner sizes, and Flash-exact rasterization (precise curve controls, conic approximations, stroke envelopes under shear transforms) are approximate in the current implementation.

> **Known failing (1 test):** MorphShape live bounds and hit testing — intermediate morph topology (compatible contours with different segment counts resampled to a shared topology) must produce correct live bounds and hit-test geometry at non-zero ratios. One test (`morph-topology`) covers this case and currently fails.

### Requirement 8: Bitmap Asset Handling

**User Story:** As a developer, I want embedded bitmaps extracted at build time and rendered at runtime, so that raster-art game assets display correctly.

#### Acceptance Criteria

1. WHEN a DefineBitsLossless or DefineBitsLossless2 tag is encountered, THE Tag_Decoder SHALL decompress the pixel data (zlib-compressed paletted or ARGB) and store the result as an RGBA pixel buffer in the Symbol_Table.
2. WHEN a DefineBitsJPEG (1–4) tag is encountered, THE Tag_Decoder SHALL store the JPEG-encoded bytes in the Symbol_Table for use by the Asset_Encoder.
3. WHEN the Bundle_Emitter assembles the output, THE Asset_Encoder SHALL write bitmap assets as PNG or JPEG files in the `assets/` subdirectory; WHEN a bitmap has a separate alpha channel, THE Asset_Encoder SHALL write a companion alpha PNG file.
4. WHEN a bitmap fill references a bitmap character, THE swflib render module SHALL draw the bitmap using the Canvas `drawImage` API with the affine transform specified in the fill style.
5. WHEN the swflib BitmapData class is instantiated from a loaded image asset, THE swflib BitmapData SHALL expose pixel-level read/write operations (`getPixel`, `setPixel`, `getPixels`, `copyPixels`) compatible with the AS3 `flash.display.BitmapData` API.

### Requirement 9: Audio Playback

**User Story:** As a developer, I want embedded sounds played back via the Web Audio API, so that game audio works without Flash.

#### Acceptance Criteria

1. WHEN a DefineSound tag is encountered, THE Tag_Decoder SHALL store the raw audio bytes and codec identifier (MP3, ADPCM, PCM, Nellymoser, or Speex) in the Symbol_Table.
2. WHEN the Bundle_Emitter assembles the output, THE Asset_Encoder SHALL emit audio assets as follows: MP3-encoded sounds are written as MP3 files; ADPCM and PCM sounds are decoded and written as WAV files using the declared frame count to trim encoder padding; Nellymoser and Speex sounds are decoded to mono WAV files WHEN FFmpeg is available at export time.
3. WHEN a StartSound action is executed in transpiled code, THE swflib sound module SHALL schedule playback of the referenced sound via `AudioContext.decodeAudioData` and `AudioBufferSourceNode`.
4. WHEN a StopSound action is executed in transpiled code, THE swflib sound module SHALL cancel any in-progress playback of the referenced sound.
5. WHEN a DefineSound tag declares a Nellymoser or Speex codec AND FFmpeg is not available at export time, THE Asset_Encoder SHALL emit a structured build-time warning naming the specific codec and character ID and substitute a silent WAV asset for that sound. WHEN FFmpeg is available, Nellymoser and Speex SHALL be decoded to WAV assets rather than substituted with silence.
6. WHEN a SoundStream sequence uses MP3, ADPCM, or PCM encoding, THE Asset_Encoder SHALL reconstruct the interleaved per-block stream frames into a single continuous audio asset, using per-block sample counts and signed seek offsets for MP3 to align timeline frames to media positions. WHEN a SoundStream uses Nellymoser or Speex AND FFmpeg is available at export time, THE Asset_Encoder SHALL decode the stream blocks to a WAV asset using per-block decoded frame sizes for frame alignment.
7. WHEN a SoundStream sequence is encountered, THE Asset_Encoder SHALL reconstruct the interleaved stream frames into a single audio file and the Timeline_Engine SHALL schedule continuous playback synchronized to the frame clock.

> **Implementation note:** MP3, ADPCM, PCM, Nellymoser, and Speex are all implemented. Nellymoser and Speex require FFmpeg on the export machine PATH; when FFmpeg is absent a structured warning is emitted and a silent WAV substitute is used. Sound.extract(), ID3 tag parsing, SoundStream sync, and SoundMixer are fully implemented and tested.

> **Known partial:** Exact audio seek behaviour under scripted playhead jumps, SoundStream browser clock drift compensation, MP3 encoder delay, autoplay policy interactions, and envelope completion timing are approximate in the current implementation.

### Requirement 10: Text and Font Rendering

**User Story:** As a developer, I want SWF text fields and fonts rendered accurately at runtime, so that UI text, scores, and labels appear correctly.

#### Acceptance Criteria

1. WHEN a DefineFont tag defines a glyph set, THE Tag_Decoder SHALL decode all glyph shape records and store them in the Symbol_Table keyed by character code.
2. WHEN a DefineText tag is placed on the Display_List, THE swflib text module SHALL draw each text record using the font size, color, and matrix from the tag.
3. WHEN a DefineEditText tag is placed on the Display_List, THE swflib text module SHALL create an HTML `<input>` or `<textarea>` element overlaid on the Canvas for editable fields, or render the initial text as Canvas text for read-only fields.
4. WHERE embedded font glyphs are present, THE Font_Encoder SHALL convert the SWF glyph paths to a browser FontFace-compatible WOFF/TTF asset file so that the swflib text module can render text using the embedded font rather than relying on a system font.
5. WHEN a DefineFont4 tag carries raw font data, THE Font_Encoder SHALL pass the raw bytes through directly as a font asset file.

> **Known partial:** CSM grid fitting — DefineFontAlignZones per-glyph alignment coordinates are decoded and stored but not yet applied to Canvas glyph rendering (pixel snapping). Mixed per-range formatting in native editable fields and RTL horizontal scrolling are incomplete.
>
> **Known failing (3 tests):** `AntiAliasType` and `GridFitType` must be exposed as plain string-valued objects rather than constructor functions, and `CSMTextSettings` data decoded from the SWF must be accessible on the corresponding `EditText` character before first paint.

### Requirement 11: Bundle Output

**User Story:** As a developer, I want the Transpiler to produce a self-contained HTML bundle for each SWF, so that I can open it in any modern browser with no additional setup.

#### Acceptance Criteria

1. WHEN transpilation succeeds for a given SWF file, THE Bundle_Emitter SHALL write a primary HTML file containing a `<canvas>` element sized to the SWF Stage dimensions and `<script>` tags that load `swoof.js` then `bundle.js` in order.
2. THE Bundle_Emitter SHALL write `swoof.js` — the assembled swflib IIFE — alongside `index.html` in the bundle folder.
3. THE Bundle_Emitter SHALL write `bundle.js` containing: the serialized timeline data (unless it is in `movie-data.js`), all asset references or data URIs, the transpiled ActionScript code, and the `mountMovie` installer call.
4. THE Bundle_Emitter SHALL write an `assets/` subdirectory containing bitmap PNG/JPEG files, audio MP3 files, and font JS files referenced by `bundle.js`.
5. WHEN the generated HTML page is opened in a browser, THE Timeline_Engine SHALL begin playback automatically at the SWF's declared frame rate without requiring user interaction.
6. THE Bundle_Emitter SHALL set the HTML `<canvas>` background color to the value declared by the SetBackgroundColor tag in the SWF.
7. THE Bundle_Emitter SHALL scale the canvas to fit the browser viewport while preserving the SWF Stage aspect ratio.
8. THE Bundle_Emitter SHALL produce valid HTML5 and ES2020-compatible JavaScript that passes syntax validation without errors.
9. THE Bundle_Emitter SHALL resolve naming collisions when two input SWF files share the same basename by appending `_2`, `_3`, and so on in the order the files appear on the command line.

### Requirement 12: CLI Interface

**User Story:** As a developer, I want a command-line interface to run the Transpiler, so that I can convert SWF files individually or in batch as part of a build pipeline.

#### Acceptance Criteria

1. THE CLI SHALL accept one or more `.swf` file paths as positional arguments and transpile each to a Bundle in a configurable output directory.
2. THE CLI SHALL accept an `--output-dir <path>` option that specifies the directory where Bundles are written; THE CLI SHALL default to the current working directory when the option is omitted.
3. THE CLI SHALL accept a `--verbose` flag that causes the CLI to print per-tag decode diagnostics and per-opcode transpilation results to standard output.
4. THE CLI SHALL accept a `--warn-unknown` flag that causes the CLI to print a warning to standard error for every unrecognized tag type or unsupported opcode encountered.
5. WHEN transpilation of a single SWF file fails with an unrecoverable error, THE CLI SHALL print the error message to standard error, skip that file, and continue processing remaining input files.
6. WHEN all input files have been processed, THE CLI SHALL exit with code 0 if no unrecoverable errors occurred, or exit with code 1 if one or more files failed.
7. THE CLI SHALL accept a `--version` flag and print the Transpiler version string to standard output.

### Requirement 13: swflib Flash API Shim

**User Story:** As a developer, I want a complete Flash API shim delivered to the browser in `swoof.js`, so that transpiled ActionScript can call `flash.*` APIs and game logic runs correctly without any plugin.

#### Acceptance Criteria

1. THE swflib SHALL implement the `flash.display` package including: DisplayObject, DisplayObjectContainer, InteractiveObject, Sprite, MovieClip, Shape, SimpleButton, Bitmap, BitmapData, Loader, LoaderInfo, and Stage.
2. THE swflib SHALL implement the `flash.events` package including: EventDispatcher, Event, MouseEvent, KeyboardEvent, TouchEvent, TimerEvent, IOErrorEvent, and ProgressEvent.
3. THE swflib SHALL implement the `flash.geom` package including: Matrix, Point, Rectangle, ColorTransform, Transform, Vector3D, Matrix3D, and PerspectiveProjection.
4. THE swflib SHALL implement the `flash.media` package including: Sound, SoundChannel, SoundMixer, and SoundTransform.
5. THE swflib SHALL implement the `flash.text` package including: TextField, TextFormat, Font, StyleSheet, and TextLineMetrics.
6. THE swflib SHALL implement the `flash.filters` package including: DropShadowFilter, GlowFilter, BlurFilter, ColorMatrixFilter, ConvolutionFilter, DisplacementMapFilter, BevelFilter, GradientBevelFilter, and GradientGlowFilter.
7. THE swflib SHALL implement the `flash.utils` package including: ByteArray, Dictionary, and Timer.
8. THE swflib SHALL implement the `flash.net` package including: URLLoader, URLRequest, LocalConnection, SharedObject, and Socket.
9. THE swflib SHALL implement the `flash.system` package including: Capabilities, System, Security, ExternalInterface, and ApplicationDomain.
10. THE swflib SHALL implement the `flash.ui` package including: ContextMenu, Keyboard, Mouse, and Multitouch.
11. THE swflib SHALL implement the `flash.xml` package including: XML, XMLList, and XMLDocument, as well as the AS3 E4X operators (`..`, `@`, `.*`).
12. THE swflib SHALL expose AVM1 global stubs for: Key, Mouse, Stage, Color, MovieClipLoader, Sound (AS2), TextField (AS2), and XML (AS2).
13. THE swflib SHALL expose a `mountMovie(movie, installScripts)` entry point that the Movie_Runtime uses to initialize and start playback when `bundle.js` runs.
14. WHEN the swflib is assembled by esbuild, THE Bundle_Emitter SHALL write the resulting IIFE as `swoof.js` in the bundle folder so it can be loaded before `bundle.js`.

> **Known partial:** The following swflib subsystems are partial in the current implementation:
> - **Display list:** exact nested Flash event ordering, negative-depth remapping for unnamed graphics, explicit indexed child insertion into isolated or projected containers.
> - **Input:** touch event delivery works; full touch event property set (touchPointID, pressure, size) is incomplete. Full-screen and in-canvas alignment in `noScale` mode are incomplete.
> - **3D display:** `rotationX` and `rotationY` scalar values are stored and readable; projection of authored subtrees and pointer hit geometry for 3D-rotated clips is not implemented.
> - **Loading:** runtime compilation of arbitrary remote SWF URLs, incremental load progress for large assets, and full browser sandbox parity are incomplete.
>
> **Known failing (2 tests):** DefineScalingGrid width/height setters on script-created sprites — when a script assigns `width` or `height` to a sprite that has an authored `DefineScalingGrid` rect, the nine-slice geometry must be computed from the sprite's local bounds. Two tests (`scaling-grid`) cover this path and currently fail.

### Requirement 14: Embedded SWF Support

**User Story:** As a developer, I want SWFs that contain embedded sub-SWFs to compile correctly, so that games using `Loader.loadBytes()` or DefineBinaryData sub-movies run in the browser.

#### Acceptance Criteria

1. WHEN a SWF contains a DefineBinaryData character whose data is a compiled SWF, THE Bundle_Emitter SHALL compile that embedded SWF to its own factory script in the `assets/` subdirectory.
2. WHEN transpiled ActionScript calls `Loader.loadBytes()` with a registered embedded SWF, THE swflib Loader SHALL resolve the call to the pre-compiled factory script rather than fetching a remote URL.
3. THE Bundle_Emitter SHALL register each embedded SWF via the `registerCompiledSwf` or `registerEmbeddedSwf` runtime API so the parent movie can instantiate it at runtime.
4. WHEN two embedded SWFs share the same linkage class name or basename, THE Bundle_Emitter SHALL deduplicate their output folder names by appending a numeric suffix.
5. WHEN a SWF references an external companion SWF by URL (via ImportAssets or LoadMovie), THE Bundle_Emitter SHALL compile the companion SWF to its own factory script and register it via `registerCompanionSwf` so cross-movie asset sharing works at runtime.
