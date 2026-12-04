# Design Document: Swoof Studio

## Overview

Swoof Studio is a Flash/Animate-style web animation editor that runs as a local Node.js HTTP server and delivers its entire UI as plain ES modules served to the browser — no build step, no bundler, no TypeScript compilation. The design follows the same pattern established by swf2js: a thin Node.js HTTP server handles file I/O and computationally heavy work (SWF parsing, export), while all interactive authoring logic runs in the browser as plain `<script type="module">` ES modules.

The editor authors `.swoof` JSON project files. These files encode stage settings, multi-scene timelines, nested symbol libraries, vector/bitmap/text display objects, motion tweens, interactive buttons, and frame labels in a single UTF-8 document. Rendering for both the authoring canvas and Preview Mode is provided by **swooflib** — the existing Flash-compatible Canvas 2D runtime in the same repository.

swoof-studio lives alongside swf2js (the SWF transpiler CLI in `swf2js/`) and swooflib (the Flash-compatible browser runtime in `swooflib/`). The editor never builds the display tree directly — it always goes through the adapter in `canvas.js`, which is the only browser module that imports swooflib.

### Design Principles

- **Plain JS throughout.** No TypeScript, no bundler, no compilation phase. This keeps onboarding cost near zero and matches the existing swf2js codebase convention.
- **Process split.** The browser owns all interactive state, rendering, and UI; the Node server owns only file I/O, asset storage, and CPU-heavy import/export operations.
- **swooflib is the render authority.** The browser never implements its own canvas drawing for display objects — it always constructs a swooflib display tree and calls `renderDisplayTree`. Overlay graphics (selection handles, rulers, grid) are drawn on a separate overlay canvas that never touches swooflib.
- **Deterministic evaluation.** `model.js` computes a fully determined stage snapshot for any frame number given only the project document. The result of evaluating frame N must be identical whether reached by playing from frame 1 or by scrubbing directly.
- **Single-file projects.** The `.swoof` JSON file is the complete, portable document. Asset files sit alongside it in the Projects Dir, referenced by filename.

---

## Architecture

### Process Split

```
┌─────────────────────────────────────────────────────────┐
│  Browser tab  (http://localhost:4810)                   │
│                                                         │
│  index.js ──► model.js          pure document state     │
│            ──► canvas.js         swooflib render adapter │
│            ──► timeline.js       timeline panel UI       │
│            ──► inspector.js      property panels         │
│            ──► tools.js          draw tool state machine │
│            ──► playback.js       frame clock             │
│            ──► preview.js        Preview Mode routing    │
│            ──► history.js        undo/redo               │
│            ──► project-io.js     serialize/parse         │
│            ──► audio.js          Web Audio preview sync  │
│            ──► masks.js          mask relationship model │
│            ──► scene-transition.js  transition preview   │
│            ──► interaction-triggers.js  trigger model    │
│            ──► frame-events.js   frame event dispatcher  │
│            ──► arithmetic.js     calculator evaluation   │
│            ──► numeric-fields.js inspector field helpers │
│            ──► scripts.js        AVM1 script store       │
└─────────────────────────────────────────────────────────┘
            HTTP (fetch / multipart)
┌─────────────────────────────────────────────────────────┐
│  Node.js  studio/server.js  (port 4810)                 │
│                                                         │
│  server/routes.js       route table                     │
│  server/projects.js     .swoof CRUD                     │
│  server/assets.js       binary upload + hash            │
│  server/swf-import.js   swf2js parser → .swoof          │
│  server/export.js       .swoof → HTML bundle / ZIP      │
│  server/swf-export.js   studio project → SWF export     │
└─────────────────────────────────────────────────────────┘
```

### Request Lifecycle

A typical edit-and-save cycle:

1. User edits document in the browser → `index.js` calls mutation functions in `document-editing.js` or `frame-editing.js`.
2. Each mutation pushes a JSON snapshot to `history.js` before applying the change.
3. `index.js` calls `canvas.js` → `display-frame.js` → swooflib to re-render the stage canvas.
4. Auto-save timer fires → `project-io.js` serializes the document → `fetch('/api/projects/:name', {method:'PUT'})` → `server/projects.js` writes the file.

### Static Asset Serving

The server serves everything under `studio/` as static files, plus the `swooflib/` directory under `/swooflib/`. This lets the browser import swooflib modules with `import { renderDisplayTree } from '/swooflib/render.js'`.

---

## Components and Interfaces

### Server-Side Modules

#### `studio/server.js`
Entry point. Creates a `node:http` server, reads `SWOOF_PROJECTS_DIR` from the environment (defaulting to `./projects`), and delegates all requests to `server/routes.js`. Logs every request to stdout as `METHOD /path → STATUS`.

#### `studio/server/routes.js`
Pure routing table. Matches method + path pattern, delegates to the appropriate handler, and writes the HTTP response. No business logic.

### Server API

All routes are under `/api/` and exchange JSON, except raw uploads and media downloads. Errors use `{ error: { code, message } }` with matching HTTP status.

| Route | Method | Purpose |
|---|---|---|
| `/api/projects` | GET | List projects: `{ id, name, revision, modified, bytes }[]` |
| `/api/projects` | POST | Create project from `{ name, project? }`. Returns `{ id, revision }` |
| `/api/projects/:id` | GET | Return assembled document, revision, part hashes, pending journal entries |
| `/api/projects/:id` | PUT | Save. `If-Match: "<revision>"` required. Body: `{ project, parts }`. 409 on stale revision |
| `/api/projects/:id` | DELETE | Delete project (confirmation required in editor) |
| `/api/projects/:id/journal` | POST | Append one entry `{ base, seq, ops }`. 409 on sequence mismatch |
| `/api/projects/:id/journal` | DELETE | Discard pending journal entries |
| `/api/projects/:id/assets` | POST | Upload one file as raw request body; `X-File-Name` header carries the URI-encoded filename. Returns asset entry |
| `/api/projects/:id/assets/:hash` | GET | Serve immutable asset bytes with `Cache-Control: immutable` |
| `/api/swf/convert` | POST | Upload SWF as raw body. Returns `{ project, report }` |
| `/api/projects/:id/export/swf` | POST | Export saved revision as SWF. `?bundle=1` also runs swf2js and returns ZIP |

**Server error handling:**

| Condition | HTTP status |
|---|---|
| Stale revision on PUT | 409 with current revision |
| Asset upload > 50 MB | 413 |
| SWF > 100 MB or > 256 MB decompressed | 413 with clear message |
| Path traversal attempt | 400 |
| Unknown `/api/` route | 404 |
| Malformed JSON body | 400 with validation description |
| Project not found | 404 |
| Filesystem error on write | 500 |

#### `studio/server/projects.js`
CRUD for `.swoof` files in the Projects Dir.

```js
/**
 * @param {string} projectsDir Absolute path to Projects Dir
 * @returns {{ list, create, read, update, delete }}
 */
export function makeProjectsHandler(projectsDir) { … }
```

- **list** → reads directory, returns `[{ name, mtime }]`
- **read** → `fs.readFile(path)`, validates JSON schema, returns parsed object
- **create** / **update** → validates JSON, writes file atomically (write temp + rename)
- **delete** → unlinks `.swoof` file; leaves Asset files in place

Schema validation checks that the parsed JSON has `format === "swoof"`, a numeric `version`, and a `stage` object with `width`, `height`, `frameRate`, and `background` fields. Any document failing validation returns HTTP 400.

#### `studio/server/assets.js`
Handles multipart/form-data uploads. Streams the file to a temp path, computes SHA-256 of the content, determines MIME type by file extension, then moves the file to `{projectsDir}/{assetHash}.{ext}`. Returns `{ id, name, type, src }`.

#### `studio/server/swf-import.js`

```js
/**
 * @param {Buffer} swfBytes
 * @returns {{ project: SwoofProject, report: ImportReport }}
 */
export async function importSwf(swfBytes) { … }
```

Calls the swf2js parser and decoder, then walks decoded tags to build a `.swoof` project:

| SWF Tag | Swoof Target |
|---------|-------------|
| `DefineShape` | `elements[].path` + `elements[].style` |
| `DefineBitsLossless` / `DefineBitsJPEG` | `assets[]` + `elements[].assetId` |
| `DefineFont` / `DefineText` | `elements[].text` |
| `DefineButton2` | `elements[].button` |
| `DefineSprite` | `symbols[]` |
| `PlaceObject` / `PlaceObject2` | `elements[].keyframes[]` |
| `FrameLabel` | `scenes[].layers[].label` |

Tags with no mapping (AVM1/AVM2 scripts, filters, blend modes, sound) are recorded in the import report with `{ tagType, characterId, frameNumber, reason }`.

#### `studio/server/export.js`

```js
/**
 * @param {SwoofProject} project
 * @param {'html'|'zip'} format
 * @param {string} projectsDir
 * @returns {AsyncIterable<Uint8Array>}
 */
export async function* exportProject(project, format, projectsDir) { … }
```

For **HTML Bundle**: passes the project through `swf2js/emitter/bundle-emitter.js` and streams the resulting HTML file.

For **ZIP Archive**: uses the Node.js `node:zlib` / `node:stream` pipeline or a pure-JS zip writer (no native addon) to package the `.swoof` file and all referenced Asset files.

#### `studio/server/swf-export.js`

Handles the studio project → SwfBuilder calls for SWF export. Translates a `SwoofProject` document back into the SWF tag stream, delegating shape, bitmap, text, and symbol encoding to the appropriate SwfBuilder APIs.

---

### Browser-Side Modules

#### `studio/src/index.js`

The application controller. Owns the single mutable `state` object (see Data Models) and wires DOM events to model mutation functions. Responsibilities:

- Initializes all panels and tools on `DOMContentLoaded`
- Routes keyboard shortcuts to `workspace.js` or history commands
- Schedules `canvas.js` re-renders after mutations
- Runs the auto-save timer (60-second debounce from last edit)
- Arbitrates between Edit Mode and Preview Mode — in Preview Mode all tool input is suppressed and pointer events are forwarded to `preview.js`

#### `studio/src/audio.js`

Manages Web Audio `AudioContext` voices during Preview Mode. For each `AudioClip` on the active scene or symbol timeline, it computes the frame-to-sample offset and schedules `AudioBufferSourceNode.start()` at the correct position when the Playhead enters the clip's frame span. When the Playhead leaves the span, the user pauses, or the editor is hidden, it calls `AudioBufferSourceNode.stop()`. Authoring scrubs trigger no audio. A failed audio decode logs a warning and leaves the project unchanged.

#### `studio/src/masks.js`

Stores `maskId` assignments and validates that mask chains contain no cycles. The rendering adapter in `display-frame.js` applies each mask by calling `swooflib.DisplayObject.mask = maskSource` on the target, using the mask source's evaluated geometry at the current frame. A hidden or blank mask source hides all its targets. Deleting a mask source clears all `maskId` references to it.

#### `studio/src/scene-transition.js`

Manages in-progress transitions. On a scene navigation action, it captures the outgoing stage as an offscreen canvas snapshot, begins revealing the destination from its configured start frame, and advances the transition by whole project frames per animation tick using the configured easing. The destination's events, audio, playhead, and input become active when the transition finishes. Stop or Exit Preview cancels any active transition immediately.

#### `studio/src/interaction-triggers.js`

Extended interaction trigger model (swipe, keyDown/keyUp, touchTap). Extends the basic click interaction with additional trigger types for richer button behaviors.

#### `studio/src/frame-events.js`

Maintains a dispatcher that the preview controller calls on each frame entry. It executes `FrameAction` entries in declared order, applying play/stop/goto/show/hide/toggle actions to the preview session's state. A `gotoFrame` or `gotoScene` action finishes the current action list immediately and enters the destination. Circular jump detection: after 100 iterations the preview halts and reports the loop location. Authoring scrubs never trigger frame events.

#### `studio/src/arithmetic.js`

Calculator evaluation for numeric inspector fields. Allows users to enter expressions like "120 + 40" or "width / 2" in numeric fields.

#### `studio/src/numeric-fields.js`

Inspector field validation and coercion helpers. Ensures numeric inputs are valid, coerces values to appropriate ranges, and handles special cases like percentages and negative values.

#### `studio/src/scripts.js`

AVM1 script store: bytecode (base64) + readable JS + attachment points. When the SWF import pipeline encounters an AVM1 block that is not a constant stop/play/goto, `swf-import.js` stores the original bytecode (base64) and SWF version in the project's `scripts` table, keyed by a content hash so identical bytecode is stored once. It calls `swf2js/transpiler/avm1/avm1-transpiler.js` only to produce a readable JavaScript rendering for display. The editor shows script actions read-only in an Actions panel.

When a project contains Script entries, Preview uses a server endpoint that compiles the project through the full swf2js transpile+emit pipeline into a temporary folder and serves it in an iframe. This path runs the same AVM1/AVM2 runtime as a published bundle, so scripted behavior in preview exactly matches the final exported output.

#### `studio/src/model.js`

Pure functional module — no DOM, no side effects, no imports from other studio modules. Exports:

```js
/**
 * Compute the display pose for every visible element at the given frame.
 * @param {SwoofProject} project
 * @param {string} sceneId
 * @param {number} frame  1-based
 * @returns {EvaluatedFrame}
 */
export function evaluateFrame(project, sceneId, frame) { … }

/**
 * Interpolate between two keyframe states according to the tween type.
 * @param {Keyframe} kfA  earlier keyframe
 * @param {Keyframe} kfB  later keyframe
 * @param {number} t      0–1 progress
 * @param {'motion'|'classic'} tweenType
 * @returns {ElementPose}
 */
export function interpolateTween(kfA, kfB, t, tweenType) { … }

/**
 * Validate a project document against the .swoof schema.
 * @param {unknown} doc
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateProject(doc) { … }
```

`evaluateFrame` is the core of deterministic playback: for each element on each visible layer it finds the governing keyframe (the last keyframe at or before `frame`), checks for a tween span, and if one exists calls `interpolateTween`.

#### `studio/src/document-editing.js`

Mutation functions for structure-level edits. Every function takes the current project (or a draft produced by JSON deep-clone) and returns a new project object. All structural mutations produce undo snapshots via `history.js` before being applied.

```js
export function addLayer(project, sceneId, layerSpec) { … }
export function removeLayer(project, sceneId, layerId) { … }
export function reorderLayers(project, sceneId, layerId, newIndex) { … }
export function addScene(project, sceneSpec) { … }
export function removeScene(project, sceneId) { … }
export function addSymbol(project, symbolSpec) { … }
export function deleteSymbol(project, symbolId) { … }
export function convertToSymbol(project, sceneId, elementIds, symbolSpec) { … }
export function convertToButton(project, sceneId, elementIds, buttonSpec) { … }
export function groupElements(project, sceneId, elementIds) { … }
export function ungroupElements(project, sceneId, groupId) { … }
```

#### `studio/src/frame-editing.js`

Mutation functions for keyframe-level edits.

```js
export function insertKeyframe(project, sceneId, layerId, frame, state) { … }
export function insertBlankKeyframe(project, sceneId, layerId, frame) { … }
export function clearFrame(project, sceneId, layerId, frame) { … }
export function setTween(project, sceneId, layerId, startFrame, tweenType) { … }
export function clearTween(project, sceneId, layerId, startFrame) { … }
export function setFrameLabel(project, sceneId, layerId, frame, label) { … }
export function moveKeyframe(project, sceneId, layerId, fromFrame, toFrame) { … }
```

Keyframe mutations operate only on the addressed `(sceneId, layerId, frame)` tuple and must not alter any other keyframe's stored values.

#### `studio/src/history.js`

```js
export function makeHistory(maxSnapshots = 64) {
  return { push, undo, redo, canUndo, canRedo }
}
```

Stores a stack of JSON-serialized project snapshots. `push(project)` serializes and appends; `undo()` and `redo()` deserialize and return the target snapshot. The stack is capped at `maxSnapshots` entries; oldest entries are discarded when the cap is reached.

#### `studio/src/project-io.js`

```js
export function serializeProject(project) { … }   // → string (JSON)
export function parseProject(jsonText) { … }       // → SwoofProject (throws on invalid)
export function newProject(stageSpec) { … }        // → SwoofProject with one empty scene
export function generateId() { … }                 // → 8-char hex string
```

Serialization is `JSON.stringify(project, null, 2)`. Parsing is `JSON.parse` followed by `model.validateProject`. IDs are generated with `crypto.getRandomValues`.

#### `studio/src/playback.js`

```js
export function makePlaybackClock(fps, onTick) {
  return { play, pause, stop, seek, getCurrentFrame, isPlaying }
}
```

Uses `requestAnimationFrame` to drive playback. `onTick(frame)` is called once per frame at the configured rate. The clock maintains a wall-clock start time and derives the current frame deterministically from elapsed time, so skipped animation frames do not cause the playhead to drift.

Nested symbol clocks are independent instances of the same `makePlaybackClock` factory, each running at the symbol's own frame rate.

#### `studio/src/canvas.js`

The rendering adapter between the document model and swooflib.

```js
/**
 * Render the project at the given frame to the given 2D canvas context.
 * @param {CanvasRenderingContext2D} ctx
 * @param {SwoofProject} project
 * @param {string} sceneId
 * @param {number} frame
 */
export function renderFrame(ctx, project, sceneId, frame) { … }
```

Internal pipeline:

1. Calls `model.evaluateFrame(project, sceneId, frame)` → `EvaluatedFrame`.
2. Passes the evaluated frame to `display-frame.js` → builds a swooflib `DisplayObjectContainer` tree.
3. Calls `renderDisplayTree(ctx, root, 0)` from `swooflib/render.js`.

The stage canvas and the overlay canvas are distinct `<canvas>` elements. All selection handles, transform knobs, rulers, and grid lines are painted on the overlay by `transform-handles.js` and `stage-guides.js` using plain Canvas 2D calls — no swooflib involvement.

#### `studio/src/display-frame.js`

```js
/**
 * @param {EvaluatedFrame} frame
 * @param {SwoofProject} project  needed for asset resolution and symbol definitions
 * @returns {DisplayObjectContainer}  swooflib root node
 */
export function buildDisplayTree(frame, project) { … }
```

Mapping rules:

| Element type | swooflib object |
|---|---|
| `shape` | `Shape` with `Graphics` commands (`beginFill`, `lineTo`, `curveTo`, etc.) |
| `bitmap` | `Bitmap` backed by `BitmapData` loaded from the asset's `src` URL |
| `text` | `TextField` with `TextFormat` (font, size, color, bold, italic, align) |
| `symbol` instance | `Sprite` or `MovieClip` — recursively builds nested display tree from symbol definition |
| `button` | `SimpleButton` with `upState`, `overState`, `downState`, `hitTestState` display objects |

Each display object's transform is set from the pose `{ x, y, scaleX, scaleY, rotation }` via swooflib's `Matrix`.

#### `studio/src/hit-test.js`

```js
/**
 * @param {SwoofProject} project
 * @param {string} sceneId
 * @param {number} frame
 * @param {number} stageX
 * @param {number} stageY
 * @returns {string[]}  element IDs under the point, front-to-back
 */
export function hitTestPoint(project, sceneId, frame, stageX, stageY) { … }
```

Builds the display tree via `display-frame.js` and calls `swooflib.hitTestPoint(displayObject, stageX, stageY)` on each element in reverse layer order. Returns all matching element IDs.

#### `studio/src/tools.js`

A state machine for the active drawing tool. Exports:

```js
export const TOOL = { SELECT:'select', RECT:'rect', ELLIPSE:'ellipse',
                       LINE:'line', PEN:'pen', TEXT:'text' }

export function makeToolState(onCommit) {
  return { activate(tool), pointerDown(e), pointerMove(e), pointerUp(e), keyDown(e) }
}
```

`onCommit(elementSpec)` is called by the tool state machine when the user finishes drawing a shape; `index.js` wires this to `document-editing.js`.

#### `studio/src/transform-handles.js`

Renders move/scale/rotate/skew handles on the overlay canvas for the current selection. Translates pointer events on handles into transform delta operations that mutate the active keyframe state via `frame-editing.js`.

#### `studio/src/stage-guides.js`

Draws rulers, grid, and snap guides on the overlay canvas. Exports `snapToGrid(x, y, gridSpacing)` used by `tools.js` and `transform-handles.js` when snapping is enabled.

#### `studio/src/preview.js`

```js
export function enterPreview(project, sceneId, ctx, onExit) { … }
export function exitPreview() { … }
```

Builds a full swooflib display tree, sets up a `requestAnimationFrame` loop, forwards DOM `mousemove`, `mousedown`, `mouseup`, and `click` events into the swooflib event system, and executes `Button_Action` descriptors (scene navigation, frame navigation, play/stop, `window.open` for URLs).

#### `studio/src/timeline.js`

Renders the timeline grid. Manages playhead drag (calling `playback.seek`), right-click context menus for keyframe insertion and clearing, tween span coloring, and frame label badges. Communicates structural mutations back to `index.js` via callbacks.

#### `studio/src/inspector.js`

Property inspector panel. Reads from and writes to the currently selected element's keyframe state. Sections: Position & Size, Transform (rotation, scale), Style (fill, stroke, gradient), Text (font, size, color, alignment), Button (state assignment, action list).

#### `studio/src/workspace.js`

Manages zoom level, pan offset, keyboard shortcut dispatch, and the stage viewport scroll container. All coordinate transforms between screen space and stage space live here.

---

## Data Models

### Core Document Type (`.swoof` JSON)

```js
/**
 * @typedef {Object} SwoofProject
 * @property {'swoof'} format
 * @property {1} version
 * @property {StageSettings} stage
 * @property {Asset[]} assets
 * @property {Symbol[]} symbols
 * @property {Scene[]} scenes
 * @property {Record<string, StoredScript>} [scripts]  optional AVM1/AVM2 script table
 */

/**
 * @typedef {Object} StageSettings
 * @property {number} width   pixel width
 * @property {number} height  pixel height
 * @property {number} frameRate  frames per second
 * @property {string} background  hex color string e.g. '#ffffff'
 */

/**
 * @typedef {Object} Asset
 * @property {string} id      8-char hex
 * @property {string} name    original filename
 * @property {'image/png'|'image/jpeg'|'image/gif'} type
 * @property {string} src     server-relative URL e.g. '/assets/abc123.png'
 * @property {number} [width]
 * @property {number} [height]
 */

/**
 * @typedef {Object} Symbol
 * @property {string} id
 * @property {string} name
 * @property {number} width
 * @property {number} height
 * @property {number} frameRate
 * @property {Layer[]} layers
 * @property {Element[]} elements
 */

/**
 * @typedef {Object} Scene
 * @property {string} id
 * @property {string} name
 * @property {number} durationFrames
 * @property {number} startFrame     1-based frame within global timeline
 * @property {boolean} loop
 * @property {Layer[]} layers
 * @property {Element[]} elements
 * @property {AudioClip[]} [audioClips]
 * @property {FrameEvent[]} [events]
 * @property {Transition} [transition]  entry transition for this scene
 */

/**
 * @typedef {Object} Layer
 * @property {string} id
 * @property {string} name
 * @property {boolean} visible
 * @property {boolean} locked
 * @property {number} order      0-based render order (0 = bottom)
 */

/**
 * @typedef {Object} Element
 * @property {string} id
 * @property {string} layerId
 * @property {string|null} symbolId  set when this element is a symbol instance
 * @property {'shape'|'bitmap'|'text'|'symbol'|'button'|'group'} type
 * @property {string|null} [assetId]
 * @property {Keyframe[]} keyframes
 * @property {VectorStyle} [style]
 * @property {PathCommand[]} [path]
 * @property {TextSpec} [text]
 * @property {ButtonSpec} [button]
 * @property {string} [maskId]        ID of the mask source element, if this element is masked
 * @property {ButtonAction[]} [interactions]  extended interaction triggers
 */

/**
 * @typedef {Object} Keyframe
 * @property {number} frame       1-based
 * @property {number} x
 * @property {number} y
 * @property {number} scaleX      1.0 = 100%
 * @property {number} scaleY
 * @property {number} rotation    degrees
 * @property {number} opacity     0–1
 * @property {'motion'|'classic'|null} [tween]  tween type starting at this keyframe
 * @property {boolean} [blank]    true = blank keyframe (hides the element)
 * @property {string} [label]     frame label
 * @property {ColorTransformSpec} [colorTransform]  for symbol instances
 */

/**
 * @typedef {Object} VectorStyle
 * @property {string|null} fill        hex color or null for no fill
 * @property {string|null} stroke      hex color or null for no stroke
 * @property {number} strokeWidth
 * @property {GradientSpec|null} [gradient]
 */

/**
 * @typedef {Object} GradientSpec
 * @property {'linear'|'radial'} type
 * @property {Array<{offset: number, color: string}>} stops
 * @property {number} angle  degrees; only used for linear gradients
 */

/**
 * @typedef {Object} PathCommand
 * @property {'M'|'L'|'C'|'Q'|'Z'} cmd
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [cx]  control point x (C/Q)
 * @property {number} [cy]  control point y (C/Q)
 * @property {number} [cx2] second control point x (C)
 * @property {number} [cy2] second control point y (C)
 */

/**
 * @typedef {Object} TextSpec
 * @property {string} content
 * @property {string} font
 * @property {number} size
 * @property {string} color
 * @property {'left'|'center'|'right'} align
 * @property {boolean} bold
 * @property {boolean} italic
 * @property {boolean} multiline
 * @property {boolean} wordWrap
 * @property {'static'|'dynamic'} textType
 * @property {string} [instanceName]  for dynamic text fields
 */

/**
 * @typedef {Object} ButtonSpec
 * @property {{ up: string, over: string, down: string, hit: string }} states  element IDs for each state
 * @property {ButtonAction[]} actions
 */

/**
 * @typedef {Object} ButtonAction
 * @property {InteractionTrigger} trigger
 * @property {FrameAction} action
 */

/**
 * @typedef {Object} ColorTransformSpec
 * @property {number} redMultiplier    0–1
 * @property {number} greenMultiplier
 * @property {number} blueMultiplier
 * @property {number} alphaMultiplier
 * @property {number} redOffset       -255–255
 * @property {number} greenOffset
 * @property {number} blueOffset
 * @property {number} alphaOffset
 */

/**
 * @typedef {Object} AudioClip
 * @property {string} assetId
 * @property {number} startFrame   - 1-based, inclusive
 * @property {number} endFrame     - 1-based, inclusive
 * @property {boolean} loop
 */

/**
 * @typedef {Object} FrameEvent
 * @property {"timelineStart"|"frameEnter"} trigger
 * @property {number} [frame]       - 1-based; only for frameEnter
 * @property {FrameAction[]} actions
 */

/**
 * @typedef {Object} FrameAction
 * @property {"play"|"stop"|"gotoFrame"|"gotoScene"|"show"|"hide"|"toggleVisibility"|"script"} type
 * @property {string|number} [target]
 * @property {boolean} [play]
 */

/**
 * @typedef {Object} Transition
 * @property {"cut"|"crossfade"|"wipe"} type
 * @property {number} durationFrames   - 1–600
 * @property {"linear"|"easeIn"|"easeOut"|"easeInOut"} easing
 */

/**
 * @typedef {Object} InteractionTrigger
 * @property {"click"|"touchTap"|"swipe"|"keyDown"|"keyUp"} type
 * @property {"up"|"down"|"left"|"right"} [direction]
 * @property {string} [key]
 */

/**
 * @typedef {Object} StoredScript
 * @property {string} id
 * @property {"avm1"} language
 * @property {number} swfVersion
 * @property {string} bytecode     - base64-encoded AVM1 bytecode
 * @property {string} source       - readable JS produced by the swf2js transpiler (display only)
 */
```

### Runtime-Only Types (not serialized)

```js
/**
 * @typedef {Object} EvaluatedFrame
 * @property {string} sceneId
 * @property {number} frame
 * @property {EvaluatedElement[]} elements   visible elements in render order
 */

/**
 * @typedef {Object} EvaluatedElement
 * @property {string} id
 * @property {'shape'|'bitmap'|'text'|'symbol'|'button'|'group'} type
 * @property {ElementPose} pose
 * @property {VectorStyle} [style]
 * @property {PathCommand[]} [path]
 * @property {TextSpec} [text]
 * @property {ButtonSpec} [button]
 * @property {string} [assetId]
 * @property {string} [symbolId]
 * @property {ColorTransformSpec} [colorTransform]
 */

/**
 * @typedef {Object} ElementPose
 * @property {number} x
 * @property {number} y
 * @property {number} scaleX
 * @property {number} scaleY
 * @property {number} rotation
 * @property {number} opacity
 */

/**
 * @typedef {Object} ImportReport
 * @property {string[]} supported   tag types that were fully mapped
 * @property {ImportIssue[]} issues tag types or instances that could not be mapped
 */

/**
 * @typedef {Object} ImportIssue
 * @property {string} tagType
 * @property {number} [characterId]
 * @property {number} [frameNumber]
 * @property {string} reason
 */
```

### Project folder storage

The Server stores each project as a folder rather than a single file, so a save writes only what changed and atomic rename keeps `project.json` consistent:

```
<Projects_Dir>/
  <projectId>/
    project.json              — commit point: stage, name, revision, part hashes, asset entries
    scenes/<id>.<hash>.json   — one scene: layers, elements, keyframes, events, audio clips
    symbols/<id>.<hash>.json  — one symbol definition
    assets/<sha256>.<ext>     — immutable media bytes
    journal.ndjson            — JSON Patch entries since the last explicit save
```

**Atomic save sequence:**
1. Write each changed part to a temp file; rename into place with its content-hash filename.
2. Write `project.json` through a temp file and `rename` — this is the commit point.
3. Truncate `journal.ndjson`; delete part files no longer referenced.

A crash before step 2 leaves the previous `project.json` intact. The editor identifies changed parts by comparing each scene/symbol's serialized hash with hashes returned by the last load or save.

**Journal:** The editor computes a JSON Patch between the last journaled snapshot and the current undo-history state, appends it to `journal.ndjson` at most once every 2 seconds and before page unload. On open, if journal entries exist for the current revision, the editor offers Recover or Discard. Replay applies the patches onto the saved document and validates with the project schema.

---

## Rendering Pipeline

### Stage Canvas Rendering

The stage canvas uses a two-layer canvas stack:

```
<div class="stage-viewport">
  <canvas id="stage-canvas">   ← swooflib renders display objects here
  <canvas id="overlay-canvas"> ← selection handles, rulers, grid
</div>
```

Both canvases are positioned absolutely with identical dimensions. Only the stage canvas is passed to `renderDisplayTree`; the overlay canvas uses plain `CanvasRenderingContext2D` calls.

### Authoring Render Path

```
index.js  (on edit or playhead change)
  │
  ▼
model.evaluateFrame(project, sceneId, frame)
  │  → walks layers in render order
  │  → for each element, finds governing keyframe
  │  → if tween span: interpolateTween(kfA, kfB, t, tweenType)
  │  → returns EvaluatedFrame { elements: EvaluatedElement[] }
  │
  ▼
display-frame.buildDisplayTree(evaluatedFrame, project)
  │  → shape     → new Shape(); g.beginFill(); g.moveTo(); g.lineTo(); g.curveTo()
  │  → bitmap    → new Bitmap(new BitmapData(imageElement))
  │  → text      → new TextField(); tf.defaultTextFormat = new TextFormat(…)
  │  → symbol    → new Sprite() or MovieClip(); recurse into symbol definition
  │  → button    → new SimpleButton(upDO, overDO, downDO, hitDO)
  │  → applies Matrix transform and optional ColorTransform to each display object
  │  → returns root DisplayObjectContainer
  │
  ▼
swooflib/render.js  renderDisplayTree(ctx, root, 0)
  │  → walks display list depth-first
  │  → saves/restores canvas state at each node
  │  → applies matrix, alpha, and color transform at each node
  │  → dispatches to shape renderer, bitmap renderer, or text renderer
  │
  ▼
stage canvas (CanvasRenderingContext2D)
```

### Preview Mode Render Path

Preview Mode builds the same display tree but wires it to live event handling:

```
preview.enterPreview(project, sceneId, ctx)
  │
  ▼
display-frame.buildDisplayTree(evaluatedFrame, project)
  │  → same tree construction
  │  → SimpleButton instances are live (swooflib hitTestPoint drives state transitions)
  │
  ▼
requestAnimationFrame loop
  │  → advance clock one frame
  │  → model.evaluateFrame(…) + buildDisplayTree(…) + renderDisplayTree(…)
  │
DOM pointer events
  │  → translated to stage coordinates
  │  → dispatched into swooflib event system
  │  → SimpleButton state transitions (up/over/down) driven by pointer
  │  → Button_Actions executed on click (scene nav, frame nav, play, stop, window.open)
```

### Keyframe Interpolation

For Motion Tweens, `interpolateTween` linearly interpolates `x`, `y`, `scaleX`, `scaleY`, `opacity` and applies shortest-path interpolation on `rotation` (wrapping through ±180°). For Classic Tweens on symbol instances, it additionally interpolates the `ColorTransform` channels.

```
t = (currentFrame - kfA.frame) / (kfB.frame - kfA.frame)
x = kfA.x + t * (kfB.x - kfA.x)
rotation = kfA.rotation + t * shortestAngle(kfA.rotation, kfB.rotation)
```

### Audio (preview only)

`audio.js` manages Web Audio `AudioContext` voices during Preview Mode. For each `AudioClip` on the active scene or symbol timeline, it computes the frame-to-sample offset and schedules `AudioBufferSourceNode.start()` at the correct position when the Playhead enters the clip's frame span. When the Playhead leaves the span, the user pauses, or the editor is hidden, it calls `AudioBufferSourceNode.stop()`. Authoring scrubs trigger no audio. A failed audio decode logs a warning and leaves the project unchanged.

### Masks

`masks.js` stores `maskId` assignments and validates that mask chains contain no cycles. The rendering adapter in `display-frame.js` applies each mask by calling `swooflib.DisplayObject.mask = maskSource` on the target, using the mask source's evaluated geometry at the current frame. A hidden or blank mask source hides all its targets. Deleting a mask source clears all `maskId` references to it.

### Scene transitions (preview only)

`scene-transition.js` manages in-progress transitions. On a scene navigation action, it captures the outgoing stage as an offscreen canvas snapshot, begins revealing the destination from its configured start frame, and advances the transition by whole project frames per animation tick using the configured easing. The destination's events, audio, playhead, and input become active when the transition finishes. Stop or Exit Preview cancels any active transition immediately.

### Frame events (preview only)

`frame-events.js` maintains a dispatcher that the preview controller calls on each frame entry. It executes `FrameAction` entries in declared order, applying play/stop/goto/show/hide/toggle actions to the preview session's state. A `gotoFrame` or `gotoScene` action finishes the current action list immediately and enters the destination. Circular jump detection: after 100 iterations the preview halts and reports the loop location. Authoring scrubs never trigger frame events.

### ActionScript scripts

When the SWF import pipeline encounters an AVM1 block that is not a constant stop/play/goto, `swf-import.js` stores the original bytecode (base64) and SWF version in the project's `scripts` table, keyed by a content hash so identical bytecode is stored once. It calls `swf2js/transpiler/avm1/avm1-transpiler.js` only to produce a readable JavaScript rendering for display. The editor shows script actions read-only in an Actions panel.

When a project contains Script entries, Preview uses a server endpoint that compiles the project through the full swf2js transpile+emit pipeline into a temporary folder and serves it in an iframe. This path runs the same AVM1/AVM2 runtime as a published bundle, so scripted behavior in preview exactly matches the final exported output.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Deterministic Frame Evaluation

*For any* valid `.swoof` project, scene ID, and frame number N, calling `evaluateFrame(project, sceneId, N)` twice in succession must return structurally equal results, and the result must equal what would be produced by evaluating every frame from 1 to N in order.

**Validates: Requirements 1.6, 4.5, 4.8, 9.5**

### Property 2: Keyframe Isolation

*For any* project, element, and keyframe at frame F, mutating the keyframe state at F using any `frame-editing.js` function must leave all keyframes at frame indices other than F with identical stored values.

**Validates: Requirements 1.6, 4.4**

### Property 3: Symbol Instance Independence

*For any* symbol placed twice on the same scene, each instance must carry an independent `ElementPose` and independent `ColorTransform` such that changing one instance's keyframe state does not alter the other instance's keyframe state.

**Validates: Requirements 5.3, 5.5**

### Property 4: Undo/Redo Round-Trip

*For any* sequence of project mutations M₁…Mₙ, applying undo n times followed by redo n times must produce a project structurally equal to the project after applying M₁…Mₙ, and applying undo k times (1 ≤ k ≤ n) must produce a project structurally equal to the project after applying M₁…Mₙ₋ₖ.

**Validates: Requirements 1.7, 3.1, 3.2, 3.3, 3.4, 4.4, 4.5, 4.6, 4.7**

### Property 5: Project Serialization Round-Trip

*For any* valid `SwoofProject` object, `parseProject(serializeProject(project))` must return a project structurally equal to the original project.

**Validates: Requirements 1.1, 1.7, 1.8**

### Property 6: SWF Import Coverage

*For any* SWF file, every character ID that appears in a `PlaceObject` or `PlaceObject2` tag must either appear as an element in the imported project's element list or appear in the import report's issue list. The union of mapped element IDs and reported character IDs must equal the full set of placed character IDs in the source SWF.

**Validates: Requirements 10.2, 10.4**

### Property 7: Preview/Scrub Pose Agreement

*For any* valid project, scene, and frame number N, the `ElementPose` values in `evaluateFrame(project, sceneId, N)` must be identical whether that call is made from the scrubbing path (Edit Mode) or from the preview tick path (Preview Mode).

**Validates: Requirements 9.1, 9.5**

### Property 8: Auto-Save Validity

*For any* project that passes `validateProject`, the JSON string produced by `serializeProject` and then written and read back by the server's `projects.read` handler must also pass `validateProject`.

**Validates: Requirements 1.9, 1.10, 11.8**

### Property 9: Frame event idempotence

*For any* scene and frame N, executing the Frame_Events attached to frame N a second time (e.g. on a loop re-entry) SHALL produce the same observable side effects as the first entry.

**Validates: Requirements 4.11**

---

### Property 10: Mask chain consistency

*For any* mask chain A → B → C (A masks B, B masks C), hiding element A in the document model SHALL cause both B and C to be hidden in the rendered output, regardless of the order in which the adapter processes the chain.

**Validates: Requirements 3.15**

---

## Error Handling

### Server Route Errors

All server routes follow a consistent error shape:

```json
{ "error": "short message", "details": "optional extended description" }
```

| Condition | HTTP status | Behavior |
|-----------|-------------|----------|
| Project name not found in Projects Dir | 404 | Return JSON error body |
| Request body is not valid JSON | 400 | Return JSON error body with parse error message |
| Project JSON fails schema validation | 400 | Return JSON error body with field-level validation messages |
| Filesystem write failure | 503 | Return JSON error body; do not corrupt existing file (atomic write) |
| Multipart upload exceeds 100 MB | 413 | Return JSON error body before reading body |
| SWF import exceeds 30 s | 504 | Return JSON error body |
| Export zip exceeds 15 s | 504 | Return JSON error body |
| SWF parse error (corrupt file) | 422 | Return JSON error body with parser error details |
| HTML bundle emitter error | 500 | Return JSON error body with emitter error message |
| Any unhandled exception in a route | 500 | Return JSON error body; log full stack trace to stdout |

The server uses Node.js `fs.rename` for atomic file writes: data is written to a `.tmp` file first, then renamed to the final filename. This prevents partial writes from corrupting a valid project file.

### Browser-Side Errors

| Condition | UI behavior |
|-----------|-------------|
| Auto-save HTTP failure | Toast notification: "Auto-save failed — changes are retained in memory." |
| Asset not found on load | Placeholder rectangle on stage; warning entry in a Warnings panel |
| Project parse error on load | Modal error dialog with raw validation messages |
| Preview Mode: button action target scene not found | Console warning; action is silently ignored |
| `renderDisplayTree` throws | Error caught; stage canvas shows last valid frame; toast notification |

---

## Testing Strategy

### Unit Tests (Node.js, Vitest)

Unit tests cover pure functions in the browser-side modules by importing them directly in Node.js (all browser-side modules are pure JS with no DOM dependency except where explicitly noted).

**`model.js`**
- `evaluateFrame` returns consistent results for the same input (determinism)
- `evaluateFrame` with a tween span returns interpolated poses between keyframes
- `evaluateFrame` on a blank keyframe returns no element for that layer
- `interpolateTween` handles rotation wrap-around correctly (e.g., 350° → 10°)
- `validateProject` accepts valid documents and rejects documents missing required fields

**`frame-editing.js`**
- `insertKeyframe` does not alter other frames on the same or different layers
- `clearFrame` removes only the addressed frame
- `setTween` stores tween type only on the start keyframe
- `moveKeyframe` moves the keyframe and updates tween spans referencing it

**`document-editing.js`**
- `addLayer` inserts a layer at the correct order index
- `removeLayer` removes all elements whose `layerId` matches
- `convertToSymbol` removes source elements from the scene and creates a symbol entry
- `groupElements` creates a group element and removes constituent elements
- `ungroupElements` restores constituent elements in the original layer

**`project-io.js`**
- `serializeProject` → `parseProject` round-trip preserves all fields
- `generateId` returns 8-char hex strings with no collisions across 1000 calls
- `newProject` returns a document that passes `validateProject`

**`history.js`**
- After N pushes + N undos + N redos, the returned document equals the post-push document
- After N pushes + K undos (K < N), redo returns the K-th post-undo document
- History stack does not grow beyond `maxSnapshots`

**`swf-import.js` (server)**
- For a minimal valid SWF, every placed character ID appears in the output project or import report
- Import report lists unsupported tags with correct tag type and frame number
- Corrupt SWF bytes cause `importSwf` to throw rather than return a partial project

**`audio.js`**
- Audio_Clip frame-to-sample offset computation
- Silence on pause/hide — `AudioBufferSourceNode.stop()` is called when the playhead leaves the clip span
- No audio triggered during authoring scrubs

**`masks.js`**
- Chain validation rejects cycles (A masks B, B masks A)
- Cycle detection works for chains of length 3 or more
- Deleting a mask source clears all `maskId` references to it in the project

**`scene-transition.js`**
- Timing math: frame count per animation tick matches configured easing
- Easing calculations for linear, easeIn, easeOut, easeInOut
- Cancellation on new navigation discards the in-progress transition immediately

**`frame-events.js`**
- Dispatch order: actions execute in declared order within each `FrameEvent`
- `gotoFrame`/`gotoScene` exits the current action list immediately on encounter
- Circular-jump detection halts preview and reports loop location after 100 iterations

**`scripts.js`**
- Bytecode deduplication: uploading identical bytecode twice produces one `scripts` table entry
- Attachment-point storage associates script IDs with correct frame/element
- Schema validation rejects entries with missing `bytecode` or `language` fields

### Integration Tests (Node.js, Vitest)

Integration tests start the actual HTTP server against a temp Projects Dir.

- `GET /api/projects` returns `[]` for an empty directory
- `POST /api/projects` followed by `GET /api/projects/:name` returns the same document
- `PUT /api/projects/:name` with valid JSON updates the file on disk
- `DELETE /api/projects/:name` removes the file; subsequent `GET` returns 404
- `POST /api/assets` with a PNG multipart body stores the file and returns `{ id, src }`
- `POST /api/swf-import` with a minimal SWF returns a project with `format === 'swoof'`
- `POST /api/export/zip` returns a valid ZIP with the `.swoof` file inside
- 404 on unknown project name, 400 on malformed JSON body, 400 on schema-invalid project
- Journal append/replay: append 10 entries, crash-simulate (kill server), reopen, verify recovery
- Revision conflict: simulate two concurrent editors, verify 409 on the second save
- Asset deduplication: upload identical bytes twice, verify one file on disk
- SWF conversion size limit: submit a padded SWF above 100 MB, verify 413

### Browser Tests (Playwright)

End-to-end tests launch the server against a fixture Projects Dir and drive a real browser.

- Load a fixture `.swoof` project → verify stage canvas renders (non-blank pixel check)
- Draw a rectangle → scrub playhead → verify the shape appears at the correct position
- Insert a keyframe at frame 10, set a motion tween → scrub to frame 5 → verify interpolated x position
- Create a symbol, place two instances, move one → verify the other is unchanged
- Undo last edit → verify stage returns to prior state → redo → verify edit returns
- Enter Preview Mode → click a button with a `gotoScene` action → verify scene changes
- Upload a PNG asset → place it on stage → verify it renders in preview
- Import a fixture SWF → verify import report lists at least one supported tag type

### Property-Based Tests (Vitest + fast-check)

Each property test is tagged with a comment in the format:
**Feature: swoof-studio, Property N: {property text}**

Property tests run a minimum of 100 iterations per property.

- **Property 1** — Generate random valid project + (sceneId, frame) pair. Assert `evaluateFrame` called twice returns deep-equal results.
- **Property 2** — Generate random project + mutation targeting (sceneId, layerId, frame). Assert all other keyframes are unmodified after the mutation.
- **Property 3** — Generate random symbol + two instances with independent transforms. Assert mutating instance A's pose leaves instance B's stored keyframe state unchanged.
- **Property 4** — Generate random sequence of mutations. Apply all, then undo all, then redo all. Assert final project equals post-mutation project.
- **Property 5** — Generate random valid `SwoofProject`. Assert `parseProject(serializeProject(p))` is deep-equal to `p`.
- **Property 6** — Generate a synthetic SWF tag stream with known placed character IDs. Assert the union of imported element IDs and report character IDs equals the input set.
- **Property 7** — Generate random project + frame N. Assert `evaluateFrame` from the scrub path and from a simulated preview tick return deep-equal poses.
- **Property 8** — Generate random valid project. Assert `serializeProject` produces JSON that passes `validateProject` when parsed.
- **Property 9** — Generate random scene + frame N with attached Frame_Events. Execute the frame events twice. Assert both executions produce the same observable side effects.
- **Property 10** — Generate random mask chains of varying depth. Assert hiding the root mask source causes all dependent elements to be absent from the rendered output, regardless of adapter processing order.
