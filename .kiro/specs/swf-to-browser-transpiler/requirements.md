# Requirements Document

## Introduction

Kiroween is a SWF-to-browser transpiler that reads compiled `.swf` binary files and emits self-contained JavaScript + Canvas/WebGL bundles that run natively in modern browsers with no plugin or runtime dependency. The approach is static transpilation: the tool parses SWF structure and bytecode once at build time and produces JavaScript the browser executes directly. Both ActionScript 2 (AVM1) and ActionScript 3 (AVM2) SWF files are in scope, with an initial focus on completeness for the SWF binary format before full bytecode coverage.

The primary test corpus is a collection of classic Flash games (Age of War, Fancy Pants Adventure, Strike Force Heroes, Plazma Burst 2, Line Rider, etc.) located in `/Users/youness/swoof/Swf/`. Output for each SWF is a standalone HTML page or JS bundle that runs in any evergreen browser.

---

## Glossary

- **Transpiler**: The Kiroween command-line tool that reads one or more `.swf` files and writes JavaScript output.
- **SWF**: The compiled Shockwave Flash binary format defined in the SWF File Format Specification (SWF-19).
- **SWF_Parser**: The component responsible for reading SWF binary data and producing an in-memory SWF document model.
- **Tag**: A self-describing binary record inside an SWF file. Tags carry graphics, shapes, sounds, bytecode, and control data.
- **Tag_Decoder**: The component that maps each Tag type code to a typed, decoded structure.
- **AVM1**: ActionScript Virtual Machine 1, used by SWF versions 1–8 (AS2 and earlier).
- **AVM2**: ActionScript Virtual Machine 2, used by SWF versions 9+ (AS3).
- **AVM1_Transpiler**: The component that converts AVM1 bytecode (DoAction / DoInitAction tags) to JavaScript.
- **AVM2_Transpiler**: The component that converts AVM2 bytecode (ABC bytecode in DoABC tags) to JavaScript.
- **Timeline**: The ordered sequence of frames that drives SWF playback, including frame labels, scripts, and display-list mutations.
- **Timeline_Engine**: The JavaScript runtime stub emitted into every output bundle that drives frame advancement.
- **Display_List**: The scene graph maintained per frame, containing placed and transformed display objects.
- **Shape_Renderer**: The component that converts SWF shape records (DefinShape tags) to Canvas 2D or WebGL draw calls.
- **Sprite**: A SWF MovieClip — a nested timeline that can be placed on the display list.
- **Bitmap**: A raster image embedded in the SWF via DefineBits / DefineBitsLossless tags.
- **Sound**: An audio asset embedded in the SWF via DefineSound / SoundStream tags.
- **Sound_Player**: The JavaScript stub emitted into output bundles that schedules and plays audio via the Web Audio API.
- **Font**: An embedded font defined by DefineFont tags.
- **Text_Renderer**: The component that converts SWF text records (DefineText / DefineEditText) to Canvas draw calls.
- **Bundle**: The output artifact produced for a single SWF — an HTML file and one or more JS/asset files.
- **Bundle_Emitter**: The component that assembles transpiled JS, assets, and the runtime stub into a Bundle.
- **Stage**: The root display surface defined by the SWF header (frame size, frame rate, background color).
- **Symbol_Table**: The in-memory map from SWF character IDs to decoded Tag structures.
- **Pretty_Printer**: The component that serializes the in-memory SWF document model back to a human-readable text representation for debugging and round-trip verification.
- **CLI**: The command-line interface entry point of the Transpiler.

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
7. THE SWF_Parser SHALL parse tags for all SWF versions from 1 through 19 (the SWF-19 specification) as defined in `/Users/youness/swoof/doc/swf-spec-19.pdf`.
8. FOR ALL valid SWF files in the test corpus, THE SWF_Parser SHALL complete parsing without an unhandled exception.

### Requirement 2: Tag Decoding

**User Story:** As a developer, I want every SWF tag type decoded into a typed structure, so that transpilation components receive structured data rather than raw bytes.

#### Acceptance Criteria

1. THE Tag_Decoder SHALL decode all Define* character tags (DefineShape 1–4, DefineMorphShape 1–2, DefineBits, DefineBitsJPEG 1–4, DefineBitsLossless 1–2, DefineSound, DefineSprite, DefineFont 1–4, DefineText 1–2, DefineEditText, DefineButton 1–2, DefineVideoStream) into typed structures and register each by character ID in the Symbol_Table.
2. THE Tag_Decoder SHALL decode all control tags (ShowFrame, PlaceObject 1–3, RemoveObject 1–2, DoAction, DoInitAction, DoABC, FrameLabel, SetBackgroundColor, FileAttributes, Metadata, End) into typed structures.
3. WHEN a tag type code is not recognized, THE Tag_Decoder SHALL store the raw bytes under an `UnknownTag` record and emit a diagnostic warning.
4. FOR ALL SWF files in the test corpus, THE Tag_Decoder SHALL decode every tag without data-boundary violations.

### Requirement 3: SWF Document Pretty-Printing

**User Story:** As a developer, I want to print the parsed SWF document model as human-readable text, so that I can inspect and debug parse output and verify round-trip fidelity.

#### Acceptance Criteria

1. THE Pretty_Printer SHALL format a parsed SWF document model as indented, human-readable text that lists the header fields and each tag in declaration order with its type name and key fields.
2. WHEN a character-definition tag is printed, THE Pretty_Printer SHALL include the character ID and tag type name.
3. WHEN a PlaceObject tag is printed, THE Pretty_Printer SHALL include the depth, character ID (if present), and matrix values.
4. FOR ALL valid SWF files, parsing then printing SHALL produce output that contains the same tag count and character IDs as the parsed model (structural round-trip property).

### Requirement 4: AVM1 Bytecode Transpilation

**User Story:** As a developer, I want AVM1 bytecode transpiled to JavaScript, so that AS2-era Flash games execute in a modern browser without an interpreter.

#### Acceptance Criteria

1. WHEN a DoAction or DoInitAction tag is encountered, THE AVM1_Transpiler SHALL transpile the contained AVM1 bytecode to a JavaScript function body.
2. THE AVM1_Transpiler SHALL transpile all AVM1 opcodes defined in the SWF-19 specification, including: Push, Pop, Add, Subtract, Multiply, Divide, Equals, LessThan, LogicalAnd, LogicalOr, Not, StringAdd, GetMember, SetMember, GetVariable, SetVariable, DefineLocal, DefineFunction, DefineFunction2, CallFunction, CallMethod, Return, Jump, If, GotoFrame, GotoLabel, Play, Stop, StopSounds, NextFrame, PrevFrame, GetProperty, SetProperty, GetURL, GetURL2, LoadMovie, UnloadMovie, NewObject, Enumerate, Enumerate2, InstanceOf, TypeOf, Delete, Delete2, Cast, Implements, Try, Throw, With, StrictEquals, Greater, StringGreater.
3. WHEN an AVM1 opcode is not in the supported set, THE AVM1_Transpiler SHALL emit a JavaScript `throw` statement with a descriptive message and log a build-time warning.
4. THE AVM1_Transpiler SHALL preserve the AVM1 register model: each function's register array is mapped to a JavaScript local array of the same length.
5. THE AVM1_Transpiler SHALL map AVM1 built-in objects (Math, String, Array, Object, MovieClip, _root, _level0) to JavaScript equivalents or generated stub objects in the emitted output.
6. FOR ALL AVM1 functions, the transpiled JavaScript SHALL accept the same positional arguments and return the same value types as the original AVM1 function for all valid inputs (behavioral equivalence property).

### Requirement 5: AVM2 Bytecode Transpilation

**User Story:** As a developer, I want AVM2 (ABC) bytecode transpiled to JavaScript, so that AS3-era Flash games execute in a modern browser without an interpreter.

#### Acceptance Criteria

1. WHEN a DoABC tag is encountered, THE AVM2_Transpiler SHALL parse the embedded ABC (ActionScript Byte Code) block per the AVM2 specification and transpile each method body to a JavaScript function.
2. THE AVM2_Transpiler SHALL transpile all AVM2 instructions defined in the AVM2 specification, including arithmetic (add, subtract, multiply, divide, modulo, negate), comparison (equals, strictequals, lessthan, lessequals, greaterthan, greaterequals), logical (not, bitnot, bitand, bitor, bitxor, lshift, rshift, urshift), stack (push, pop, dup, swap), local variable (getlocal, setlocal), scope (pushscope, popscope, getscopeobject), property access (getproperty, setproperty, getslot, setslot, findpropstrict, findproperty), control flow (jump, iftrue, iffalse, ifeq, ifne, iflt, ifle, ifgt, ifge, ifstricteq, ifstrictne), object creation (newobject, newarray, newactivation, newclass, construct, constructsuper, constructprop, callproperty, callpropvoid, callsuper, callsupervoid), type (coerce, coerce_a, coerce_s, checkfilter, instanceof, istype, istypelate, astype, astypelate, typeof), and return (returnvalue, returnvoid).
3. WHEN an AVM2 instruction is not in the supported set, THE AVM2_Transpiler SHALL emit a JavaScript `throw` statement with a descriptive message and log a build-time warning.
4. THE AVM2_Transpiler SHALL map AVM2 multinames to JavaScript property accesses using the local name component, discarding namespace qualifiers in non-conflicting cases and emitting a warning when a namespace is required for disambiguation.
5. THE AVM2_Transpiler SHALL map the AVM2 class hierarchy (extends, implements) to JavaScript ES6 class declarations with equivalent method bodies.
6. FOR ALL AVM2 methods with pure-function semantics (no I/O, no display-list side effects), the transpiled JavaScript function SHALL return the same value as the original AVM2 method for all valid inputs (behavioral equivalence property).

### Requirement 6: Timeline and Display List

**User Story:** As a developer, I want the SWF timeline and display list faithfully represented in the emitted JavaScript, so that frame-by-frame animation and MovieClip nesting work correctly.

#### Acceptance Criteria

1. THE Timeline_Engine SHALL advance frames at the frame rate declared in the SWF header, expressed in frames per second, using `requestAnimationFrame` for scheduling.
2. WHEN a ShowFrame tag is reached during playback, THE Timeline_Engine SHALL commit all pending PlaceObject and RemoveObject mutations to the Display_List and trigger a render pass.
3. WHEN a PlaceObject tag specifies a character ID, THE Timeline_Engine SHALL instantiate the referenced symbol and place it at the given depth with the given transformation matrix and color transform.
4. WHEN a PlaceObject tag specifies no character ID (modify mode), THE Timeline_Engine SHALL update only the transformation matrix and color transform of the existing display object at the given depth.
5. WHEN a RemoveObject tag is encountered, THE Timeline_Engine SHALL remove the display object at the given depth from the Display_List.
6. WHEN a DefineSprite tag defines a Sprite, THE Timeline_Engine SHALL treat the Sprite's internal tag list as an independent nested timeline that runs in sync with the root timeline.
7. WHILE a Sprite is set to stopped, THE Timeline_Engine SHALL hold the Sprite on its current frame and not advance it.
8. THE Timeline_Engine SHALL execute FrameLabel tags and expose frame label strings as named jump targets callable from transpiled ActionScript.

### Requirement 7: Shape and Vector Rendering

**User Story:** As a developer, I want SWF vector shapes rendered accurately on the HTML Canvas, so that game graphics appear correctly without Flash.

#### Acceptance Criteria

1. WHEN a DefineShape (1–4) tag is placed on the Display_List, THE Shape_Renderer SHALL issue Canvas 2D path commands that reproduce the shape's fill and stroke geometry.
2. THE Shape_Renderer SHALL support all SWF fill styles: solid color fills, linear gradient fills, radial gradient fills, focal gradient fills, and clipped bitmap fills.
3. THE Shape_Renderer SHALL support SWF line styles including solid-color strokes with the specified width, cap style, and join style.
4. WHEN a DefineMorphShape tag is placed on the Display_List, THE Shape_Renderer SHALL interpolate between the start and end shape geometry at the ratio specified by the containing PlaceObject tag.
5. WHEN a transformation matrix is applied to a display object, THE Shape_Renderer SHALL apply the equivalent `canvas.setTransform` call before rendering the object.
6. WHEN a color transform is applied to a display object, THE Shape_Renderer SHALL apply the multiplicative and additive color components via Canvas compositing or pixel manipulation.

### Requirement 8: Bitmap Asset Handling

**User Story:** As a developer, I want embedded bitmaps extracted and rendered, so that raster-art game assets display correctly.

#### Acceptance Criteria

1. WHEN a DefineBitsLossless or DefineBitsLossless2 tag is encountered, THE Tag_Decoder SHALL decompress the pixel data (zlib-compressed paletted or ARGB) and store the result as an RGBA pixel buffer in the Symbol_Table.
2. WHEN a DefineBitsJPEG (1–4) tag is encountered, THE Tag_Decoder SHALL store the JPEG-encoded bytes in the Symbol_Table for use by the Bundle_Emitter.
3. WHEN the Bundle_Emitter assembles the output, THE Bundle_Emitter SHALL embed bitmap assets as base64-encoded data URIs or as separate binary files referenced by relative URL.
4. WHEN a bitmap fill references a bitmap character, THE Shape_Renderer SHALL draw the bitmap using the Canvas `drawImage` API with the affine transform specified in the fill style.

### Requirement 9: Audio Playback

**User Story:** As a developer, I want embedded sounds played back via the Web Audio API, so that game audio works without Flash.

#### Acceptance Criteria

1. WHEN a DefineSound tag is encountered, THE Tag_Decoder SHALL store the raw audio bytes and codec identifier (MP3, ADPCM, PCM, Nellymoser, or Speex) in the Symbol_Table.
2. WHEN the Bundle_Emitter assembles the output, THE Bundle_Emitter SHALL embed MP3 audio assets as base64-encoded data URIs or separate binary files and emit Web Audio API decoding stubs. MP3 decoded via the Web Audio API is the full supported audio scope for this version.
3. WHEN a StartSound action is executed in transpiled code, THE Sound_Player SHALL schedule playback of the referenced sound via `AudioContext.decodeAudioData` and `AudioBufferSourceNode`.
4. WHEN a StopSound action is executed in transpiled code, THE Sound_Player SHALL cancel any in-progress playback of the referenced sound.
5. WHEN a DefineSound tag declares a codec of ADPCM, PCM, Nellymoser, or Speex, THE Sound_Player SHALL log a structured build-time warning that names the specific codec and the character ID, substitute silence for that asset in the emitted Bundle, and continue processing. ADPCM, PCM, Nellymoser, and Speex support is explicitly out of scope for this version and deferred to a future extension.
6. THE Sound_Player SHALL expose a codec-handler registration interface so that future codec implementations can be registered without modifying the Sound_Player core (open for extension, closed for modification).
7. WHEN a SoundStream sequence is encountered, THE Sound_Player SHALL reconstruct the interleaved stream frames into a single audio buffer and schedule continuous playback synchronized to the Timeline_Engine frame clock.

### Requirement 10: Text and Font Rendering

**User Story:** As a developer, I want SWF text fields and fonts rendered accurately on Canvas, so that UI text, scores, and labels appear correctly.

#### Acceptance Criteria

1. WHEN a DefineFont tag defines a glyph set, THE Tag_Decoder SHALL decode all glyph shape records and store them in the Symbol_Table keyed by character code.
2. WHEN a DefineText tag is placed on the Display_List, THE Text_Renderer SHALL draw each text record using the font size, color, and matrix from the tag.
3. WHEN a DefineEditText tag is placed on the Display_List, THE Text_Renderer SHALL create an HTML `<input>` or `<textarea>` element overlaid on the Canvas for editable fields, or render the initial text as Canvas text for read-only fields.
4. WHERE embedded font glyphs are present, THE Text_Renderer SHALL render text using the glyph path data from the Symbol_Table rather than relying on a system font.

### Requirement 11: Bundle Output

**User Story:** As a developer, I want the Transpiler to produce a self-contained HTML bundle for each SWF, so that I can open it in any modern browser with no additional setup.

#### Acceptance Criteria

1. WHEN transpilation succeeds for a given SWF file, THE Bundle_Emitter SHALL write a primary HTML file containing a `<canvas>` element sized to the SWF Stage dimensions and a `<script>` tag that loads the transpiled JS.
2. THE Bundle_Emitter SHALL emit a single JavaScript file (or inline script) that includes: the transpiled ActionScript code, the Timeline_Engine stub, the Sound_Player stub, and all asset data URIs or asset loader references.
3. WHEN the generated HTML page is opened in a browser, THE Timeline_Engine SHALL begin playback automatically at the SWF's declared frame rate without requiring user interaction.
4. THE Bundle_Emitter SHALL set the HTML `<canvas>` background color to the value declared by the SetBackgroundColor tag in the SWF.
5. THE Bundle_Emitter SHALL scale the canvas to fit the browser viewport while preserving the SWF Stage aspect ratio.
6. THE Bundle_Emitter SHALL produce valid HTML5 and ES2020-compatible JavaScript that passes syntax validation without errors.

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

### Requirement 13: SWF Format Round-Trip Fidelity

**User Story:** As a developer, I want to verify that parsing and pretty-printing preserve all structural information, so that I can trust the parse stage as a foundation for transpilation.

#### Acceptance Criteria

1. FOR ALL valid SWF files in the test corpus, the count of tags produced by the SWF_Parser SHALL equal the count of tag entries in the Pretty_Printer output (tag-count round-trip property).
2. FOR ALL valid SWF files in the test corpus, every character ID registered in the Symbol_Table SHALL appear in the Pretty_Printer output (character-ID completeness property).
3. FOR ALL valid SWF files in the test corpus, re-parsing a re-serialized SWF SHALL produce a Symbol_Table with the same set of character IDs as the original parse (full round-trip property).
