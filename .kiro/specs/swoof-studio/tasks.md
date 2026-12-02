# Implementation Plan: Swoof Studio

## Overview

Swoof Studio is built as a plain-JS Node.js HTTP server (`studio/server.js`) that serves a browser UI of ES modules with no build step. The implementation follows the architecture split in the design: the server owns file I/O and heavy import/export; the browser owns all interactive authoring state and rendering via swooflib. Tasks are sequenced so each step produces runnable, integrated code before the next step extends it.

## Tasks

- [ ] 1. Server scaffold and static serving
  - [ ] 1.1 Create `studio/server.js` entry point
    - Start a `node:http` server on port 4820
    - Read `SWOOF_PROJECTS_DIR` from env, default to `./projects`
    - Delegate all requests to `studio/server/routes.js`
    - Log each request to stdout as `METHOD /path → STATUS`
    - Create the `projects` directory if it does not exist on startup
    - _Requirements: 11.1, 11.9_
  - [ ] 1.2 Create `studio/server/routes.js` route table
    - Match method + URL path pattern and dispatch to handler stubs
    - Return `404 { error }` for unknown routes
    - Write a shared `sendJSON(res, status, body)` helper used by all handlers
    - _Requirements: 11.3, 11.7_
  - [ ] 1.3 Serve static files from `studio/` and expose `swooflib/` under `/swooflib/`
    - Stream files with correct `Content-Type` headers
    - Return 404 for missing static assets
    - _Requirements: 11.2_
  - [ ] 1.4 Create `studio/index.html` and `studio/src/index.js` shells
    - Minimal HTML page that imports `src/index.js` as `type="module"`
    - `index.js` logs "Swoof Studio ready" to the console on `DOMContentLoaded`
    - _Requirements: 11.1, 11.2_
  - [ ]* 1.5 Write server route integration tests
    - `GET /` returns 200 with HTML
    - `GET /swooflib/render.js` returns 200
    - Unknown route returns 404 JSON
    - _Requirements: 11.2, 11.7_

- [ ] 2. Document model (`project-io.js`, `model.js`)
  - [ ] 2.1 Implement `studio/src/project-io.js`
    - `generateId()` — 8-char hex via `crypto.getRandomValues`
    - `newProject(stageSpec)` — returns a valid `SwoofProject` with one empty scene
    - `serializeProject(project)` — `JSON.stringify(project, null, 2)`
    - `parseProject(jsonText)` — `JSON.parse` + `validateProject`, throws on invalid
    - _Requirements: 1.1, 1.2, 1.3_
  - [ ] 2.2 Implement `model.validateProject` in `studio/src/model.js`
    - Check `format === 'swoof'`, numeric `version`, `stage` object with `width`, `height`, `frameRate`, `background`
    - Return `{ valid, errors }` — never throw
    - _Requirements: 1.2, 11.8_
  - [ ] 2.3 Implement `model.evaluateFrame(project, sceneId, frame)`
    - Walk layers in render order
    - For each element find governing keyframe (last keyframe ≤ frame)
    - If tween span exists, call `interpolateTween(kfA, kfB, t, tweenType)`
    - Return `EvaluatedFrame { sceneId, frame, elements }`
    - _Requirements: 1.6, 4.5, 4.8, 9.5_
  - [ ] 2.4 Implement `model.interpolateTween(kfA, kfB, t, tweenType)`
    - Linear interpolation for `x`, `y`, `scaleX`, `scaleY`, `opacity`
    - Shortest-path interpolation for `rotation` (wrap through ±180°)
    - For `classic` tweens also interpolate `ColorTransform` channels
    - _Requirements: 4.5, 4.6_
  - [ ]* 2.5 Write property test for deterministic frame evaluation (Property 1)
    - **Property 1: Deterministic Frame Evaluation**
    - Generate random valid project + (sceneId, frame). Assert `evaluateFrame` called twice returns deep-equal results. Assert result equals evaluation reached by playing frames 1..N in order.
    - **Validates: Requirements 1.6, 4.5, 4.8, 9.5**
    - _Requirements: 1.6, 4.5, 4.8, 9.5_
  - [ ]* 2.6 Write property test for project serialization round-trip (Property 5)
    - **Property 5: Project Serialization Round-Trip**
    - Generate random valid `SwoofProject`. Assert `parseProject(serializeProject(p))` is deep-equal to `p`.
    - **Validates: Requirements 1.1, 1.7, 1.8**
    - _Requirements: 1.1, 1.7, 1.8_
  - [ ]* 2.7 Write unit tests for `project-io.js` and `model.js`
    - `serializeProject` → `parseProject` preserves all fields
    - `generateId` returns no collisions across 1000 calls
    - `newProject` passes `validateProject`
    - `evaluateFrame` returns interpolated poses within a tween span
    - `evaluateFrame` on blank keyframe returns no element for that layer
    - `interpolateTween` handles 350° → 10° rotation wrap correctly
    - `validateProject` accepts valid docs and rejects docs missing required fields
    - _Requirements: 1.1, 1.2, 1.6, 4.5_

- [ ] 3. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Stage canvas and swooflib rendering adapter
  - [ ] 4.1 Create the two-layer canvas stack in `index.html`
    - `#stage-canvas` for swooflib rendering, `#overlay-canvas` for handles and guides
    - Both positioned absolutely with identical dimensions inside `.stage-viewport`
    - _Requirements: 2.1_
  - [ ] 4.2 Implement `studio/src/display-frame.js` — `buildDisplayTree(evaluatedFrame, project)`
    - Map `shape` → swooflib `Shape` with `Graphics` commands
    - Map `bitmap` → swooflib `Bitmap` backed by `BitmapData`
    - Map `text` → swooflib `TextField` with `TextFormat`
    - Map `symbol` instance → `Sprite`/`MovieClip` with recursive nested display tree
    - Map `button` → swooflib `SimpleButton` with four state display objects
    - Apply `Matrix` transform and optional `ColorTransform` to each display object
    - _Requirements: 9.1, 2.1_
  - [ ] 4.3 Implement `studio/src/canvas.js` — `renderFrame(ctx, project, sceneId, frame)`
    - Call `model.evaluateFrame`, then `buildDisplayTree`, then `renderDisplayTree`
    - Stage canvas background filled with the project's `stage.background` color before each render
    - _Requirements: 2.1, 2.10, 9.1_
  - [ ] 4.4 Implement `studio/src/workspace.js` — zoom, pan, viewport
    - Track zoom level (10%–3200%) and pan offset
    - Apply CSS transform to `.stage-viewport` on zoom/pan change
    - Expose `screenToStage(x, y)` and `stageToScreen(x, y)` coordinate transforms
    - _Requirements: 2.2, 2.3_
  - [ ]* 4.5 Write unit tests for `canvas.js` / `display-frame.js`
    - `buildDisplayTree` with a shape element produces a `Shape` node
    - `buildDisplayTree` with a bitmap element produces a `Bitmap` node
    - `renderFrame` calls `renderDisplayTree` with the constructed root
    - _Requirements: 2.1, 9.1_

- [ ] 5. Drawing tools (rect, ellipse, line, pen, text, select)
  - [ ] 5.1 Implement `studio/src/document-editing.js` — structural mutations
    - `addLayer`, `removeLayer`, `reorderLayers`
    - `addScene`, `removeScene`
    - `addSymbol`, `deleteSymbol`
    - `convertToSymbol`, `convertToButton`
    - `groupElements`, `ungroupElements`
    - Each function accepts the current project and returns a new project (immutable)
    - _Requirements: 3.9, 3.10, 5.1, 8.1_
  - [ ] 5.2 Implement `studio/src/frame-editing.js` — keyframe mutations
    - `insertKeyframe`, `insertBlankKeyframe`, `clearFrame`
    - `setTween`, `clearTween`, `setFrameLabel`, `moveKeyframe`
    - Each mutation operates only on the addressed `(sceneId, layerId, frame)` tuple
    - _Requirements: 4.4, 4.5, 4.7_
  - [ ]* 5.3 Write property test for keyframe isolation (Property 2)
    - **Property 2: Keyframe Isolation**
    - Generate random project + mutation targeting a specific (sceneId, layerId, frame). Assert all keyframes at other frame indices are unmodified after the mutation.
    - **Validates: Requirements 1.6, 4.4**
    - _Requirements: 1.6, 4.4_
  - [ ] 5.4 Implement `studio/src/tools.js` — drawing tool state machine
    - Export `TOOL` constants: `SELECT`, `RECT`, `ELLIPSE`, `LINE`, `PEN`, `TEXT`
    - `makeToolState(onCommit)` — returns `{ activate, pointerDown, pointerMove, pointerUp, keyDown }`
    - Each tool handles its own pointer event sequence and calls `onCommit(elementSpec)` on completion
    - `RECT` creates axis-aligned rectangular `PathCommand[]`
    - `ELLIPSE` creates elliptical path commands
    - `LINE` creates a single stroke segment
    - `PEN` accumulates anchor points and Bezier control handles on each click/drag
    - `TEXT` creates a `TextField` on click
    - `SELECT` handles rubber-band drag and shift-click multi-select
    - Apply active fill, stroke color, and stroke width to created shapes (Requirements 3.6)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [ ] 5.5 Implement `studio/src/transform-handles.js`
    - Draw move/scale/rotate handles on the overlay canvas for the selected element(s)
    - Translate pointer events on handles into transform delta mutations via `frame-editing.js`
    - Support multi-select combined bounding box (Requirements 2.8)
    - Snap positions to grid when snapping is enabled (Requirements 2.6)
    - _Requirements: 2.7, 2.8_
  - [ ] 5.6 Implement `studio/src/stage-guides.js`
    - Draw rulers (calibrated in stage pixels at current zoom) on the overlay
    - Draw pixel grid overlay at configured spacing when grid is enabled
    - `snapToGrid(x, y, gridSpacing)` exported for use by tools and handles
    - _Requirements: 2.4, 2.5, 2.6_
  - [ ] 5.7 Wire tools into `index.js`
    - On `DOMContentLoaded`, initialize tool state machine; wire toolbar button clicks to `tools.activate`
    - `onCommit` calls `insertKeyframe` → re-renders stage canvas
    - _Requirements: 3.1–3.5_
  - [ ]* 5.8 Write unit tests for `tools.js` and `document-editing.js`
    - Rect tool produces correct path commands
    - `addLayer` inserts at the correct order index
    - `removeLayer` removes all matching elements
    - `convertToSymbol` removes source elements and creates symbol entry
    - `groupElements` creates group, removes constituents
    - `ungroupElements` restores constituents in original layer
    - _Requirements: 3.1, 3.2, 5.1_

- [ ] 6. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 7. Timeline panel (frames, layers, keyframes, playhead)
  - [ ] 7.1 Implement `studio/src/playback.js` — `makePlaybackClock(fps, onTick)`
    - Use `requestAnimationFrame`; derive frame deterministically from wall-clock start time
    - Expose `play`, `pause`, `stop`, `seek`, `getCurrentFrame`, `isPlaying`
    - _Requirements: 4.9, 4.10_
  - [ ] 7.2 Implement `studio/src/timeline.js` — timeline grid UI
    - Render Layer rows × frame columns grid
    - Keyframe markers: filled circle for keyframe, open circle for blank keyframe
    - Tween spans colored between paired keyframes
    - Frame label badges above labeled columns
    - Playhead drag calls `playback.seek` and re-renders stage canvas (scrubbing)
    - Right-click context menu: insert keyframe, insert blank keyframe, clear frame
    - Play/Pause/Stop and Loop toggle buttons wired to `playback`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.8, 4.9, 4.10_
  - [ ]* 7.3 Write unit tests for `playback.js`
    - `play` → `pause` → `getCurrentFrame` returns a stable frame number
    - `seek(N)` sets current frame to N
    - Frame clock does not drift when animation frames are skipped
    - _Requirements: 4.9_

- [ ] 8. Keyframe authoring and motion tweens
  - [ ] 8.1 Implement tween span visualization in `timeline.js`
    - Highlight frames between two keyframes with the tween type color
    - Right-click span option to clear tween
    - _Requirements: 4.5, 4.6_
  - [ ] 8.2 Wire `setTween` and `clearTween` from `frame-editing.js` to timeline context menu
    - Motion tween: interpolates `x`, `y`, `scaleX`, `scaleY`, `rotation`, `opacity`
    - Classic tween: additionally interpolates `ColorTransform` for symbol instances
    - _Requirements: 4.5, 4.6_
  - [ ] 8.3 Implement `studio/src/hit-test.js` — `hitTestPoint(project, sceneId, frame, stageX, stageY)`
    - Build display tree via `display-frame.buildDisplayTree`
    - Call `swooflib.hitTestPoint` on each element in reverse layer order
    - Return array of matching element IDs front-to-back
    - _Requirements: 2.7_
  - [ ]* 8.4 Write unit tests for `frame-editing.js`
    - `insertKeyframe` does not alter other frames on the same or different layers
    - `clearFrame` removes only the addressed frame
    - `setTween` stores tween type only on the start keyframe
    - `moveKeyframe` moves the keyframe and updates tween spans referencing it
    - _Requirements: 4.4, 4.5_

- [ ] 9. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Symbol library (create, edit-in-place, place instances)
  - [ ] 10.1 Implement `convertToSymbol` and `addSymbol` in `document-editing.js`
    - `convertToSymbol` removes source elements from the scene, creates symbol entry in `project.symbols`
    - `addSymbol` registers a new symbol without converting existing elements
    - _Requirements: 5.1_
  - [ ] 10.2 Implement symbol placement — add instance element to a keyframe
    - Instance element has `type: 'symbol'`, references `symbolId`, carries independent `ElementPose` and `ColorTransform`
    - _Requirements: 5.2, 5.3_
  - [ ] 10.3 Implement edit-in-place mode in `index.js`
    - On double-click of an instance, dim surrounding content and switch active editing context to that symbol's timeline
    - Exiting edit-in-place restores parent context without altering other instances
    - _Requirements: 5.4, 5.5_
  - [ ] 10.4 Implement symbol library panel in the browser UI
    - List symbol names with thumbnail previews
    - Warn before deleting a symbol that has live instances
    - _Requirements: 5.7, 5.8_
  - [ ] 10.5 Propagate symbol artwork changes to all instances
    - When a symbol's layers/elements change, trigger a full stage re-render so all instances reflect the update
    - _Requirements: 5.6_
  - [ ]* 10.6 Write property test for symbol instance independence (Property 3)
    - **Property 3: Symbol Instance Independence**
    - Generate random symbol + two instances with independent transforms. Assert mutating instance A's pose leaves instance B's stored keyframe state unchanged.
    - **Validates: Requirements 5.3, 5.5**
    - _Requirements: 5.3, 5.5_

- [ ] 11. Text tool and TextField rendering
  - [ ] 11.1 Extend `tools.js` TEXT tool to create a `TextSpec` element on click
    - `type: 'text'`, default `font`, `size`, `color`, `align`, `textType: 'static'`
    - _Requirements: 6.1, 6.2_
  - [ ] 11.2 Implement text property controls in `studio/src/inspector.js` (Text section)
    - Font family, font size, color, bold, italic, horizontal alignment
    - Toggle between `static` and `dynamic` text type; dynamic exposes instance name field
    - Multi-line and word-wrap checkboxes
    - Each control writes to the active element's `TextSpec` via `frame-editing.js` and re-renders
    - _Requirements: 6.2, 6.3, 6.4_
  - [ ] 11.3 Verify `display-frame.js` maps `TextSpec` to `TextField`/`TextFormat` correctly
    - Pass all `TextSpec` fields to swooflib `TextField` and `TextFormat` APIs
    - Confirm multi-line wrapping at the field's configured width
    - _Requirements: 6.4, 6.5_
  - [ ]* 11.4 Write unit tests for text rendering path
    - `buildDisplayTree` with a text element produces a `TextField` node
    - `TextFormat` font, size, bold, italic, align are set from `TextSpec`
    - _Requirements: 6.3, 6.5_

- [ ] 12. Bitmap asset import and rendering
  - [ ] 12.1 Implement `studio/server/assets.js` — multipart upload handler
    - Stream file to temp path, compute SHA-256, determine MIME type by extension
    - Move file to `{projectsDir}/{assetHash}.{ext}`
    - Return `{ id, name, type, src }`
    - _Requirements: 7.1, 11.4_
  - [ ] 12.2 Wire `POST /api/assets` route in `routes.js`
    - Reject uploads over 100 MB with HTTP 413 before reading the body
    - _Requirements: 7.1, 11.4_
  - [ ] 12.3 Implement asset panel in the browser UI
    - Display registered assets; allow placing a Bitmap element onto the stage
    - Show placeholder rectangle and warning for missing assets on project load
    - _Requirements: 7.2, 7.5_
  - [ ] 12.4 Implement bitmap fill mode in `inspector.js` Style section
    - When bitmap fill is selected, show asset picker; write `assetId` to `VectorStyle`
    - _Requirements: 7.4_
  - [ ]* 12.5 Write integration test for asset upload
    - `POST /api/assets` with a PNG multipart body stores file, returns `{ id, src }`
    - Missing asset referenced in a loaded project triggers warning
    - _Requirements: 7.1, 7.5, 11.4_

- [ ] 13. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 14. Interactive buttons (SimpleButton, states, actions)
  - [ ] 14.1 Implement `convertToButton` in `document-editing.js`
    - Convert selected display objects to a `SimpleButton` symbol with four state layers: Up, Over, Down, Hit
    - Add button symbol to `project.symbols`
    - _Requirements: 8.1, 8.2_
  - [ ] 14.2 Implement button state editing in the editor
    - Allow user to select each state layer of a SimpleButton and edit its display objects independently
    - _Requirements: 8.3_
  - [ ] 14.3 Implement Button Actions editor in `inspector.js` Button section
    - List current actions; add/remove actions
    - Supported types: `gotoScene`, `gotoFrame`, `play`, `stop`, `openURL`
    - Write `ButtonAction[]` to the element's `ButtonSpec` in the keyframe state
    - _Requirements: 8.4, 8.5_
  - [ ]* 14.4 Write unit tests for `convertToButton`
    - Resulting symbol has exactly four state layers named Up, Over, Down, Hit
    - Source elements are removed from the scene
    - _Requirements: 8.1, 8.2_

- [ ] 15. Preview mode (live playback, button interactions)
  - [ ] 15.1 Implement `studio/src/preview.js` — `enterPreview` and `exitPreview`
    - Build full swooflib display tree from current project state
    - Run `requestAnimationFrame` loop advancing the clock at the project frame rate
    - Forward `mousemove`, `mousedown`, `mouseup`, `click` DOM events to swooflib event system
    - Execute `Button_Action` descriptors: scene nav, frame nav, play, stop, `window.open`
    - _Requirements: 9.1, 9.2, 9.3, 8.6, 8.7_
  - [ ] 15.2 Wire Preview Mode toggle in `index.js`
    - Entering Preview Mode suppresses all tool input
    - Exiting restores authoring view without altering project data
    - _Requirements: 9.4_
  - [ ] 15.3 Verify scrub path and preview tick agree on frame poses
    - Both paths call the same `model.evaluateFrame`; no branch may produce different poses
    - _Requirements: 9.5_
  - [ ]* 15.4 Write property test for preview/scrub pose agreement (Property 7)
    - **Property 7: Preview/Scrub Pose Agreement**
    - Generate random project + frame N. Assert `evaluateFrame` from the scrub path and from a simulated preview tick return deep-equal poses.
    - **Validates: Requirements 9.1, 9.5**
    - _Requirements: 9.1, 9.5_
  - [ ]* 15.5 Write Playwright browser test for Preview Mode
    - Enter Preview Mode → click a button with `gotoScene` action → verify scene changes
    - _Requirements: 9.1, 8.6_

- [ ] 16. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 17. Property inspector panel
  - [ ] 17.1 Implement `studio/src/inspector.js` — Position & Size section
    - Read/write `x`, `y`, `scaleX`, `scaleY` from selected element's keyframe state
    - Each change calls the appropriate `frame-editing.js` mutation and triggers a re-render
    - _Requirements: 2.7_
  - [ ] 17.2 Implement inspector Transform section
    - Rotation and scale controls for the selected element
    - _Requirements: 2.7_
  - [ ] 17.3 Implement inspector Style section
    - Solid fill color (RGBA), stroke color, stroke width
    - Linear/radial gradient editor: color stops and angle
    - Bitmap fill mode (Requirements 7.4)
    - _Requirements: 3.6, 3.7, 3.8, 7.4_
  - [ ] 17.4 Implement alignment commands
    - Align left, right, top, bottom, center horizontal, center vertical
    - Distribute horizontally, distribute vertically
    - Operate on the current multi-selection; write updated positions via `frame-editing.js`
    - _Requirements: 2.9_
  - [ ]* 17.5 Write unit tests for alignment commands
    - Align-left sets all selected elements' `x` to the minimum `x` of the selection
    - Distribute-horizontally spaces elements evenly
    - _Requirements: 2.9_

- [ ] 18. History (undo/redo)
  - [ ] 18.1 Implement `studio/src/history.js` — `makeHistory(maxSnapshots)`
    - `push(project)` serializes and appends to stack
    - `undo()` and `redo()` deserialize and return the target snapshot
    - Cap stack at `maxSnapshots` (default 64), discarding oldest entries
    - _Requirements: (implicit from design — required for all editing operations)_
  - [ ] 18.2 Wire history into `index.js`
    - Every structural and keyframe mutation pushes a snapshot before applying the change
    - Cmd/Ctrl+Z calls `history.undo()` and re-renders; Cmd/Ctrl+Shift+Z or Cmd/Ctrl+Y calls `history.redo()`
    - _Requirements: 4.4, 5.1_
  - [ ]* 18.3 Write property test for undo/redo round-trip (Property 4)
    - **Property 4: Undo/Redo Round-Trip**
    - Generate random sequence of project mutations M₁…Mₙ. Apply all, undo n times, redo n times. Assert final project equals post-mutation project. Assert undo k times produces project equal to post M₁…Mₙ₋ₖ.
    - **Validates: Requirements 1.7, 3.1, 3.2, 3.3, 3.4, 4.4, 4.5, 4.6, 4.7**
    - _Requirements: 4.4, 4.5_
  - [ ]* 18.4 Write unit tests for `history.js`
    - N pushes + N undos + N redos returns post-push document
    - N pushes + K undos (K < N) → redo returns K-th post-undo document
    - Stack does not grow beyond `maxSnapshots`
    - _Requirements: (history design spec)_

- [ ] 19. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 20. Project persistence (save/load via server API)
  - [ ] 20.1 Implement `studio/server/projects.js` — `makeProjectsHandler(projectsDir)`
    - `list` → reads directory, returns `[{ name, mtime }]`
    - `read` → `fs.readFile`, validates JSON schema, returns parsed object; 404 if not found
    - `create` / `update` → validate JSON, atomic write (write `.tmp` + `fs.rename`); 400 on invalid schema
    - `delete` → unlinks `.swoof` file; 404 if not found
    - _Requirements: 1.7, 1.8, 11.3, 11.7, 11.8_
  - [ ] 20.2 Wire all five project CRUD routes in `routes.js`
    - `GET /api/projects`, `POST /api/projects`, `GET /api/projects/:name`, `PUT /api/projects/:name`, `DELETE /api/projects/:name`
    - _Requirements: 11.3_
  - [ ] 20.3 Implement project open/save UI in the browser
    - File menu: New, Open (shows project list), Save, Save As
    - On Open, fetch `GET /api/projects/:name`, call `parseProject`, load into editor state
    - On Save, call `serializeProject`, send `PUT /api/projects/:name`
    - _Requirements: 1.7, 1.8_
  - [ ]* 20.4 Write integration tests for project CRUD routes
    - `GET /api/projects` returns `[]` for empty directory
    - `POST` then `GET` returns same document
    - `PUT` with valid JSON updates file on disk
    - `DELETE` removes file; subsequent `GET` returns 404
    - 404 on unknown project name, 400 on malformed JSON, 400 on schema-invalid project
    - _Requirements: 11.3, 11.7, 11.8_
  - [ ]* 20.5 Write property test for auto-save validity (Property 8)
    - **Property 8: Auto-Save Validity**
    - Generate random valid project. Assert `serializeProject` produces JSON that, when written and read back by `projects.read`, passes `validateProject`.
    - **Validates: Requirements 1.9, 1.10, 11.8**
    - _Requirements: 1.9, 1.10, 11.8_

- [ ] 21. Auto-save
  - [ ] 21.1 Implement auto-save timer in `index.js`
    - Debounce 60 seconds from the last edit; fire only when there are unsaved changes
    - On timer fire, call `serializeProject` and `PUT /api/projects/:name`
    - On HTTP failure, show toast: "Auto-save failed — changes are retained in memory."
    - _Requirements: 1.9, 1.10_
  - [ ]* 21.2 Write unit test for auto-save debounce logic
    - Multiple rapid edits produce at most one save per 60-second window
    - HTTP failure triggers toast and retains in-memory state
    - _Requirements: 1.9, 1.10_

- [ ] 22. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 23. SWF import pipeline
  - [ ] 23.1 Implement `studio/server/swf-import.js` — `importSwf(swfBytes)`
    - Call swf2js `src/parser` and `src/decoder` to extract SWF payload
    - Walk decoded tags and map to `.swoof` project structures per the design tag table
    - Record unsupported tags in `ImportReport` with `{ tagType, characterId, frameNumber, reason }`
    - Return `{ project, report }`
    - _Requirements: 10.1, 10.2, 10.4_
  - [ ] 23.2 Wire `POST /api/swf-import` route
    - Accept `.swf` multipart upload; reject files > 50 MB before processing
    - Return populated project JSON on success; 422 on corrupt SWF; 504 on timeout
    - _Requirements: 10.1, 10.3, 10.6_
  - [ ] 23.3 Display import report in the browser after a successful import
    - Modal or panel listing each approximated or dropped item by SWF tag type and frame number
    - _Requirements: 10.5_
  - [ ]* 23.4 Write property test for SWF import coverage (Property 6)
    - **Property 6: SWF Import Coverage**
    - Generate synthetic SWF tag stream with known placed character IDs. Assert the union of imported element IDs and report character IDs equals the full set of placed character IDs in the source SWF.
    - **Validates: Requirements 10.2, 10.4**
    - _Requirements: 10.2, 10.4_
  - [ ]* 23.5 Write unit and integration tests for `swf-import.js`
    - Minimal valid SWF: every placed character ID appears in output or report
    - Import report lists unsupported tags with correct tag type and frame number
    - Corrupt SWF bytes cause `importSwf` to throw rather than return a partial project
    - `POST /api/swf-import` with minimal SWF returns `format === 'swoof'`
    - _Requirements: 10.1, 10.2, 10.4_

- [ ] 24. HTML bundle export
  - [ ] 24.1 Implement `studio/server/export.js` — `exportProject(project, format, projectsDir)`
    - **HTML bundle**: pass project through `src/emitter/bundle-emitter.js`, stream resulting HTML
    - **ZIP archive**: package `.swoof` file + all referenced asset files using `node:zlib` / `node:stream` (no native addon); stream result
    - _Requirements: 12.1, 12.3_
  - [ ] 24.2 Wire `POST /api/export/html` and `POST /api/export/zip` routes
    - HTML route: stream `Content-Type: text/html` response; 500 on emitter error
    - ZIP route: stream `Content-Type: application/zip` response; 504 if > 15 s
    - _Requirements: 12.1, 12.3, 12.4, 12.5_
  - [ ] 24.3 Implement export menu items in the browser UI
    - "Export HTML Bundle" triggers `POST /api/export/html` and downloads the result
    - "Export ZIP Archive" triggers `POST /api/export/zip` and downloads the result
    - "Export Project JSON" offers the in-memory `.swoof` JSON as a browser download (no server call)
    - _Requirements: 12.1, 12.2, 12.3_
  - [ ]* 24.4 Write integration tests for export routes
    - `POST /api/export/zip` returns a valid ZIP containing the `.swoof` file
    - HTML bundle emitter error returns 500 with JSON error body
    - _Requirements: 12.1, 12.3, 12.4_

- [ ] 25. Checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 26. Alignment tools, rulers, grid/snap
  - [ ] 26.1 Implement ruler rendering in `stage-guides.js`
    - Horizontal and vertical rulers alongside the stage view
    - Calibrate tick marks in stage pixels at the current zoom level
    - _Requirements: 2.4_
  - [ ] 26.2 Implement grid overlay in `stage-guides.js`
    - Render pixel grid at configured spacing when grid is enabled
    - _Requirements: 2.5_
  - [ ] 26.3 Implement snap logic in `stage-guides.js` and `transform-handles.js`
    - `snapToGrid(x, y, gridSpacing)` used by tools and handles when snapping is enabled
    - _Requirements: 2.6_
  - [ ] 26.4 Wire grid/snap toggle controls in the editor UI
    - Menu or toolbar items to enable/disable grid display and snapping
    - _Requirements: 2.5, 2.6_
  - [ ]* 26.5 Write unit tests for `snapToGrid`
    - Point within half a grid cell snaps to the nearest grid line
    - Point exactly on a grid line is unchanged
    - _Requirements: 2.6_

- [ ] 27. Final checkpoint — Ensure all tests pass, ask the user if questions arise.

- [ ] 28. Test suite (unit model tests, server route tests, Playwright browser tests)
  - [ ] 28.1 Set up Vitest configuration for the workspace
    - Configure Vitest to run Node.js-compatible unit and integration tests from `studio/test/`
    - _Requirements: (testing infrastructure)_
  - [ ] 28.2 Consolidate and organize all unit tests into `studio/test/unit/`
    - `model.test.js`, `project-io.test.js`, `frame-editing.test.js`, `document-editing.test.js`, `history.test.js`, `tools.test.js`
    - _Requirements: (testing coverage)_
  - [ ] 28.3 Consolidate all server integration tests into `studio/test/integration/`
    - `projects.test.js`, `assets.test.js`, `swf-import.test.js`, `export.test.js`
    - Each integration test starts the server against a temp Projects Dir
    - _Requirements: (testing coverage)_
  - [ ] 28.4 Consolidate all property-based tests into `studio/test/property/`
    - `property1-deterministic-frame.test.js`, `property2-keyframe-isolation.test.js`
    - `property3-symbol-independence.test.js`, `property4-undo-redo.test.js`
    - `property5-serialization.test.js`, `property6-swf-coverage.test.js`
    - `property7-preview-scrub.test.js`, `property8-autosave-validity.test.js`
    - Each test is tagged `Feature: swoof-studio, Property N: {text}` and runs ≥ 100 iterations
    - _Requirements: (all correctness properties)_
  - [ ] 28.5 Set up Playwright configuration and fixtures
    - Launch server against a fixture Projects Dir
    - Fixture `.swoof` projects for canvas render tests, tween tests, preview tests
    - _Requirements: (browser test infrastructure)_
  - [ ]* 28.6 Write Playwright end-to-end browser tests
    - Load fixture project → verify stage canvas renders (non-blank pixel check)
    - Draw a rectangle → scrub playhead → verify shape appears at correct position
    - Insert keyframe at frame 10, set motion tween → scrub to frame 5 → verify interpolated x
    - Create symbol, place two instances, move one → verify the other is unchanged
    - Undo last edit → verify prior state → redo → verify edit returns
    - Upload PNG asset → place on stage → verify renders in preview
    - Import fixture SWF → verify import report lists at least one supported tag type
    - _Requirements: 2.7, 4.5, 5.3, 7.1, 9.1, 10.5_

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- All browser-side modules are plain ES modules with no build step; Node.js imports them directly in tests
- The server uses atomic writes (`fs.rename`) to prevent partial corruption of `.swoof` files
- swooflib is the sole render authority for display objects; overlay graphics use plain Canvas 2D
- Property tests use fast-check and run a minimum of 100 iterations per property
- Checkpoints ensure incremental integration before each major feature group
- Task 28 consolidates test infrastructure; individual test sub-tasks throughout the list cover the same tests during development

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5", "2.1", "2.2"] },
    { "id": 3, "tasks": ["2.3", "2.4"] },
    { "id": 4, "tasks": ["2.5", "2.6", "2.7"] },
    { "id": 5, "tasks": ["3"] },
    { "id": 6, "tasks": ["4.1", "4.2"] },
    { "id": 7, "tasks": ["4.3", "4.4"] },
    { "id": 8, "tasks": ["4.5", "5.1", "5.2"] },
    { "id": 9, "tasks": ["5.3", "5.4"] },
    { "id": 10, "tasks": ["5.5", "5.6"] },
    { "id": 11, "tasks": ["5.7"] },
    { "id": 12, "tasks": ["5.8"] },
    { "id": 13, "tasks": ["6"] },
    { "id": 14, "tasks": ["7.1"] },
    { "id": 15, "tasks": ["7.2"] },
    { "id": 16, "tasks": ["7.3", "8.1", "8.2"] },
    { "id": 17, "tasks": ["8.3"] },
    { "id": 18, "tasks": ["8.4"] },
    { "id": 19, "tasks": ["9"] },
    { "id": 20, "tasks": ["10.1", "10.2"] },
    { "id": 21, "tasks": ["10.3", "10.4", "10.5"] },
    { "id": 22, "tasks": ["10.6", "11.1"] },
    { "id": 23, "tasks": ["11.2", "11.3"] },
    { "id": 24, "tasks": ["11.4", "12.1", "12.2"] },
    { "id": 25, "tasks": ["12.3", "12.4"] },
    { "id": 26, "tasks": ["12.5"] },
    { "id": 27, "tasks": ["13"] },
    { "id": 28, "tasks": ["14.1"] },
    { "id": 29, "tasks": ["14.2", "14.3"] },
    { "id": 30, "tasks": ["14.4", "15.1"] },
    { "id": 31, "tasks": ["15.2", "15.3"] },
    { "id": 32, "tasks": ["15.4", "15.5"] },
    { "id": 33, "tasks": ["16"] },
    { "id": 34, "tasks": ["17.1", "17.2"] },
    { "id": 35, "tasks": ["17.3", "17.4"] },
    { "id": 36, "tasks": ["17.5", "18.1"] },
    { "id": 37, "tasks": ["18.2"] },
    { "id": 38, "tasks": ["18.3", "18.4"] },
    { "id": 39, "tasks": ["19"] },
    { "id": 40, "tasks": ["20.1", "20.2"] },
    { "id": 41, "tasks": ["20.3"] },
    { "id": 42, "tasks": ["20.4", "20.5"] },
    { "id": 43, "tasks": ["21.1"] },
    { "id": 44, "tasks": ["21.2"] },
    { "id": 45, "tasks": ["22"] },
    { "id": 46, "tasks": ["23.1", "23.2"] },
    { "id": 47, "tasks": ["23.3"] },
    { "id": 48, "tasks": ["23.4", "23.5"] },
    { "id": 49, "tasks": ["24.1", "24.2"] },
    { "id": 50, "tasks": ["24.3"] },
    { "id": 51, "tasks": ["24.4"] },
    { "id": 52, "tasks": ["25"] },
    { "id": 53, "tasks": ["26.1", "26.2", "26.3"] },
    { "id": 54, "tasks": ["26.4"] },
    { "id": 55, "tasks": ["26.5"] },
    { "id": 56, "tasks": ["27"] },
    { "id": 57, "tasks": ["28.1"] },
    { "id": 58, "tasks": ["28.2", "28.3", "28.4", "28.5"] },
    { "id": 59, "tasks": ["28.6"] }
  ]
}
```
