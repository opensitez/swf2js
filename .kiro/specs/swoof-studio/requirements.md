# Requirements Document

## Introduction

Swoof Studio is a Flash/Animate-style web animation editor delivered as a local Node.js server (`npm run studio` from a checkout, or `npx -p swf2js studio`). It opens in a browser at `http://localhost:4810`. The editor authors `.swoof` JSON project files containing stages, multi-scene timelines, named layers, nested symbol libraries, vector/bitmap/text objects, tweens, and interactive buttons. swoof-studio lives alongside swf2js (the SWF transpiler CLI in `swf2js/`) and swooflib (the Flash-compatible browser runtime in `swooflib/`). The editor uses swooflib for all rendering — it constructs swooflib display objects from the document model at each frame and calls `renderDisplayTree()`. The native project format is `.swoof` JSON. The server stores projects as folders with hashed parts for atomic saves and incremental updates. Rendering is handled by swooflib, the existing Flash-compatible Canvas 2D runtime in the same repository. The editor requires no build step and uses plain ES modules in the browser alongside a Node.js HTTP server.

## Glossary

- **Studio**: The swoof-studio web application and its Node.js server process.
- **Editor**: The browser-side ES-module UI that the Studio serves.
- **Server**: The Node.js HTTP process (`studio/server.js`) that serves the Editor and provides the REST API.
- **Project**: A single `.swoof` JSON file representing one Flash-style document.
- **Scene**: A named, independently sequenced section of a Project, each with its own timeline.
- **Timeline**: The ordered sequence of frames in a Scene or Symbol.
- **Layer**: A named, ordered track within a Timeline that holds display objects frame-by-frame.
- **Keyframe**: A frame on a Layer that explicitly stores a display object's state.
- **Blank_Keyframe**: A Keyframe that explicitly hides the display object on that Layer.
- **Tween**: An interpolation segment between two Keyframes that the Studio computes at playback.
- **Symbol**: A reusable display object (MovieClip) with its own nested Timeline, stored in the Symbol_Library.
- **Symbol_Library**: The per-Project collection of all defined Symbols.
- **Instance**: A placed reference to a Symbol on a Layer, carrying its own transform and color transform.
- **Stage**: The canvas area that represents the final output frame, defined by width, height, background color, and frame rate.
- **Display_Object**: Any object placed on the Stage or in a Symbol timeline — Shape, Bitmap, TextField, SimpleButton, or Instance.
- **Shape**: A vector drawing created with drawing tools, backed by swooflib `Shape`/`Graphics`.
- **Bitmap**: A raster image asset (PNG, JPEG, or GIF) placed on the Stage.
- **TextField**: A text display object backed by swooflib `TextField`/`TextFormat`.
- **SimpleButton**: An interactive button with Up, Over, Down, and Hit states, backed by swooflib `SimpleButton`.
- **Button_Action**: A declarative event handler on a SimpleButton (go to scene, go to frame, play, stop, open URL).
- **SWF**: A binary Adobe Flash file; source format for the import pipeline.
- **Asset**: Any external file (PNG, JPEG, GIF, WAV, MP3, Ogg, FLAC, M4A, or SWF) uploaded to the Server and stored alongside a Project.
- **Projects_Dir**: The configurable filesystem directory where the Server stores project folders (default `./studio-projects`, override via `SWOOF_PROJECTS_DIR` or `--projects`).
- **Preview_Mode**: An in-editor playback mode that runs swooflib rendering and enables button interactions.
- **Scrubbing**: Manual dragging of the playhead through Timeline frames.
- **Frame_Label**: A named bookmark attached to a specific frame in a Timeline.
- **Playhead**: The current-frame cursor in the Timeline UI.
- **Transform**: Affine position, scale, and rotation applied to a Display_Object, backed by swooflib `Matrix`.
- **Color_Transform**: Per-channel multiply/offset color adjustment applied to an Instance, backed by swooflib `ColorTransform`.
- **Gradient**: A linear or radial color gradient used as a fill in a Shape.
- **swf2js**: The SWF parser and decoder in the sibling `swf2js/` directory used for SWF import.
- **swooflib**: The Flash-compatible browser runtime in the sibling `swooflib/` directory used for Preview_Mode rendering.
- **HTML_Bundle**: A self-contained HTML/JS export produced by the swf2js transpile pipeline.
- **Journal**: An append-only NDJSON file of JSON Patch entries recording edits since the last explicit save, enabling recovery after a crash or closed tab.
- **Import_Report**: A structured listing of SWF features that were approximated (converted with visible differences) or dropped (not converted) during import.
- **Frame_Event**: A typed action (play, stop, goto frame, goto scene, show/hide element, run script) attached to a frame entry or timeline start.
- **Interaction_Trigger**: The input event that activates a button — click/tap (default), touch tap, directional swipe, key press, or key release.
- **Mask**: A closed vector element used as a clipping region for one or more other elements; several targets can share one source, and mask chains intersect.
- **Audio_Clip**: A placed reference to an audio Asset on a timeline, with configurable start frame, end frame, and loop setting.
- **Script**: A stored ActionScript bytecode block imported from a SWF, kept at its original attachment point (frame, button, clip event) with a readable JavaScript rendering for display.
- **Transition**: A visual effect (cut, crossfade, or wipe) applied when navigating from one Scene to another in Preview_Mode.

---

## Requirements

### Requirement 1: Project and Document Model

**User Story:** As an animator, I want to create, save, and reload `.swoof` project files, so that my work persists between sessions and is portable.

#### Acceptance Criteria

1. THE Studio SHALL represent every Project as a single UTF-8 JSON file with the `.swoof` extension.
2. THE Studio SHALL store Stage settings (pixel width, pixel height, frames-per-second, background color as a hex string) at the top level of the Project JSON.
3. THE Studio SHALL store one or more named Scenes in the Project JSON, each containing an independent Timeline.
4. THE Studio SHALL store the Symbol_Library as a named map of Symbols within the Project JSON, each Symbol containing its own nested Timeline with Layers and Keyframes.
5. THE Studio SHALL store Layers within each Timeline as an ordered array, each carrying a name, a locked flag, a hidden flag, and an array of Keyframes.
6. THE Studio SHALL store each Keyframe as a frame index paired with the serialized state of all Display_Objects on that Layer at that frame.
7. WHEN the user saves a Project, THE Server SHALL write the Project JSON to a file in the Projects_Dir using the project name as the filename.
8. WHEN the user loads a Project, THE Server SHALL read the named `.swoof` file from the Projects_Dir and return its JSON to the Editor.
9. THE Studio SHALL auto-save the active Project to the Server at most every 60 seconds while the Editor is open and the Project has unsaved changes.
10. IF the Server cannot write the auto-save file due to a filesystem error, THEN THE Studio SHALL display an error notification and retain the pending changes in memory.
11. THE Studio SHALL store the Project as a folder containing `project.json` (the commit point listing part hashes), one JSON file per Scene (`scenes/<id>.<hash>.json`), one JSON file per Symbol (`symbols/<id>.<hash>.json`), and asset files (`assets/<sha256>.<ext>`).
12. WHEN the user saves a Project, THE Server SHALL write only the Scenes and Symbols that changed since the previous save (identified by content hash) and write `project.json` last via a temp-file rename, so a crash leaves the previous revision intact.
13. WHEN saving a Project, IF the client's revision does not match the server's current revision, THE Server SHALL return HTTP 409 (conflict) rather than overwriting newer work.
14. THE Studio SHALL support undo and redo for all authoring operations, up to 64 history entries, each restoring the Scene, active Layer, selection, and Playhead position alongside the document state.
15. THE Studio SHALL record edits progressively as a Journal on the Server, appending a JSON Patch entry at most once every 2 seconds and before the page unloads.
16. WHEN the Editor opens a Project that has Journal entries newer than its last save, THE Studio SHALL offer to recover those entries or discard them before the Project becomes editable.

---

### Requirement 2: Stage and Canvas

**User Story:** As a designer, I want an interactive stage canvas with zoom, pan, rulers, grid, and snapping, so that I can position and align objects precisely.

#### Acceptance Criteria

1. THE Editor SHALL render the Stage as a Canvas element sized to the Project's width and height, centered in the stage view.
2. WHEN the user zooms the stage view, THE Editor SHALL scale the Canvas element and its overlays between 10% and 800% of the nominal Stage size.
3. WHEN the user pans the stage view, THE Editor SHALL translate the Canvas element within the stage viewport.
4. THE Editor SHALL display horizontal and vertical rulers alongside the stage view, calibrated in Stage pixels at the current zoom level.
5. WHERE the grid is enabled, THE Editor SHALL render a pixel grid overlay on the stage view at the configured grid spacing.
6. WHERE snapping is enabled, THE Editor SHALL snap Display_Object positions to the nearest grid line when the user drags them.
7. WHEN the user clicks a Display_Object on the Stage, THE Editor SHALL display Transform handles (move, scale, rotate) around the selected object.
8. THE Editor SHALL support multi-select via rubber-band drag and shift-click, displaying a combined bounding box with Transform handles.
9. THE Editor SHALL provide alignment commands (align left, right, top, bottom, center horizontal, center vertical, distribute horizontally, distribute vertically) that operate on the current selection.
10. THE Stage SHALL display the background color defined in the Project's Stage settings.
11. THE Editor SHALL provide a compact panel drawer for narrow viewports so that the Properties, Objects, and Library panels remain accessible without obscuring the stage view.

---

### Requirement 3: Drawing Tools

**User Story:** As a designer, I want vector drawing tools with fill, stroke, and gradient options, so that I can author shapes directly on the Stage.

#### Acceptance Criteria

1. THE Editor SHALL provide a Rectangle tool that creates a Shape with an axis-aligned rectangular path.
2. THE Editor SHALL provide an Ellipse tool that creates a Shape with an elliptical path.
3. THE Editor SHALL provide a Line tool that creates a Shape consisting of a single straight stroke segment.
4. THE Editor SHALL provide a Pen tool that creates a Shape with a Bezier path defined by anchor points and control handles.
5. THE Editor SHALL provide a Text tool that creates a TextField on the Stage when the user clicks and types.
6. WHEN the user creates or selects a Shape, THE Editor SHALL apply the currently active fill color and stroke color and stroke width to that Shape.
7. THE Editor SHALL support solid fill colors specified as RGBA values.
8. THE Editor SHALL support linear and radial Gradient fills on Shapes, with configurable color stops and angles.
9. THE Editor SHALL allow the user to group two or more selected Display_Objects into a single composite object that can be moved, scaled, rotated, and placed in a Symbol as a unit.
10. WHEN the user ungroups a grouped object, THE Editor SHALL restore each constituent Display_Object as an independent Display_Object in the same Layer.
11. THE Editor SHALL provide a Polygon/Star tool that creates closed shapes with a configurable number of sides or points; less-used vector presets SHALL be grouped in a More menu.
12. WHEN the user applies a linear or radial Gradient, THE Editor SHALL allow configuring a two-color gradient with an angle (linear) or focal point (radial).
13. WHEN a Gradient or effect (blur, glow, drop shadow) is defined on both endpoint Keyframes of a Tween and the types match, THE Editor SHALL interpolate the gradient colors and effect parameters over the Tween span.
14. THE Editor SHALL support per-element effects: one BlurFilter, GlowFilter, or DropShadowFilter per Display_Object.
15. THE Editor SHALL allow any selected closed vector element to be used as a Mask for one or more other elements. A Mask uses its evaluated fill geometry and transform each frame; a hidden or blank Mask source hides its targets. Multiple targets may share one Mask source; Mask chains intersect.

---

### Requirement 4: Timeline

**User Story:** As an animator, I want a Flash-style timeline with keyframes, tweens, frame labels, and playback controls, so that I can build frame-by-frame and interpolated animations.

#### Acceptance Criteria

1. THE Editor SHALL render the Timeline as a grid with Layer rows on the vertical axis and frame numbers on the horizontal axis.
2. THE Editor SHALL represent each Keyframe as a filled circle marker at the corresponding frame column in its Layer row.
3. THE Editor SHALL represent each Blank_Keyframe as an open circle marker at the corresponding frame column in its Layer row.
4. WHEN the user right-clicks a frame cell, THE Editor SHALL offer options to insert a Keyframe, insert a Blank_Keyframe, or clear the frame.
5. THE Editor SHALL support Motion Tweens between two Keyframes on the same Layer, linearly interpolating position, scale, rotation, and opacity over the frames between them.
6. THE Editor SHALL support Classic Tweens on Layers whose Keyframes contain Symbol Instances, interpolating Transform and Color_Transform between paired Keyframes.
7. WHEN the user assigns a Frame_Label to a frame, THE Editor SHALL store the label string in the Project JSON and display it as a text tag above that frame column in the Timeline.
8. WHEN the user drags the Playhead, THE Editor SHALL update the Stage to display the state of all Display_Objects at the frame under the Playhead (Scrubbing).
9. THE Editor SHALL provide Play, Pause, and Stop controls that drive playback through the Timeline at the Project's configured frame rate.
10. THE Editor SHALL provide a Loop toggle; WHILE Loop is enabled, THE Editor SHALL return the Playhead to frame 1 upon reaching the last frame during playback.
11. THE Editor SHALL support Frame_Events attached to specific frame entries or to timeline start: play, stop, goto frame, goto scene, show element, hide element, toggle visibility, and run script.
12. WHEN the user inserts or removes a frame, THE Editor SHALL shift all later Keyframes and Frame_Event frame numbers together so the relative spacing of keys is preserved.
13. THE Editor SHALL represent object presence visually: filled spans show when the Display_Object is present; hollow keyframe markers begin blank spans.
14. THE Editor SHALL support Frame_Labels attached to frames as named navigation targets; Frame_Labels SHALL shift with frame insertion/removal.

---

### Requirement 5: Animation and Tweens

**User Story:** As an animator, I want keyframe-based animation with style tweens and multiple easing options, so that I can create smooth motion and visual transitions.

#### Acceptance Criteria

1. WHEN the user creates a Motion Tween between two Keyframes, THE Editor SHALL interpolate position, dimensions, scale, rotation, skew, and opacity over the frames between them.
2. THE Editor SHALL support easing options for Tweens: linear, ease-in, ease-out, ease-in-out, and hold (discrete).
3. WHEN both endpoint Keyframes define a matching style property (fill color, stroke color, gradient colors, effect parameters), THE Editor SHALL interpolate that property over the Tween span using the Tween's easing.
4. WHEN the fill type or effect type differs between endpoint Keyframes, THE Editor SHALL apply a hold/discrete change at the destination Keyframe rather than interpolating incompatible types.
5. FOR ALL frames during Scrubbing, THE Editor SHALL evaluate the same interpolated pose as playback evaluates at that frame (deterministic evaluation property).
6. Editing a Keyframe SHALL NOT change the stored values of any other Keyframe on that Layer (keyframe isolation property).

---

### Requirement 6: Symbol Library

**User Story:** As an animator, I want a symbol library of reusable MovieClip symbols, so that I can place instances and edit nested animations without duplicating artwork.

#### Acceptance Criteria

1. THE Editor SHALL allow the user to create a new Symbol from selected Display_Objects, naming the Symbol and storing it in the Symbol_Library.
2. THE Editor SHALL allow the user to place an Instance of any Symbol from the Symbol_Library onto the Stage or into another Symbol's Timeline.
3. WHEN the user places an Instance, THE Editor SHALL assign that Instance an independent Transform and Color_Transform, stored in the Keyframe that holds the Instance.
4. WHILE the user edits a Symbol in-place, THE Editor SHALL dim the surrounding Stage content and show only the Symbol's own Timeline and Layers as the active editing context.
5. WHEN the user finishes editing a Symbol in-place, THE Editor SHALL return to the parent Scene or Symbol context without altering other Instances of that Symbol.
6. WHEN the user modifies a Symbol's artwork, THE Editor SHALL update all Instances of that Symbol in all Scenes and parent Symbols.
7. THE Editor SHALL display the Symbol_Library as a panel listing Symbol names with thumbnail previews.
8. WHEN the user deletes a Symbol from the Symbol_Library, THE Editor SHALL warn the user if one or more Instances of that Symbol exist in the Project before removing it.
9. EACH Instance SHALL support independent playback modes: inherit the Symbol's default playback, loop continuously, play once and hold the final frame, or hold a single specified frame.
10. AN Instance's clock SHALL follow the parent Playhead from its placement frame; reappearance after a Blank_Keyframe span SHALL start a new exposure from the Symbol's start frame.

---

### Requirement 7: Text and Fonts

**User Story:** As a designer, I want to add and style text on the Stage, so that I can include labels, captions, and dynamic content in animations.

#### Acceptance Criteria

1. THE Editor SHALL support Static text fields that display fixed text content defined at authoring time.
2. THE Editor SHALL support Dynamic text fields that expose an instance name so that Button_Actions or Frame_Scripts can update the displayed text at runtime.
3. WHEN the user selects a TextField, THE Editor SHALL provide controls for font family, font size, text color, bold, italic, and horizontal alignment (left, center, right).
4. THE TextField SHALL support multi-line text with automatic line wrapping at the field's configured width.
5. THE Editor SHALL pass all TextField properties to the swooflib `TextField` and `TextFormat` APIs when rendering in Preview_Mode.

---

### Requirement 8: Bitmap Assets

**User Story:** As a designer, I want to import and place raster images on the Stage, so that I can include photographs and pre-rendered artwork in animations.

#### Acceptance Criteria

1. WHEN the user uploads a PNG, JPEG, or GIF file, THE Server SHALL store the file in the Projects_Dir alongside the active Project and register the file as an Asset in the Project JSON.
2. WHEN the user places a Bitmap Asset on the Stage, THE Editor SHALL create a Bitmap Display_Object referencing that Asset's filename.
3. THE Editor SHALL allow the user to scale, rotate, and flip a Bitmap Display_Object using Transform handles.
4. THE Editor SHALL allow the user to use a Bitmap Asset as a fill source inside a Shape by selecting bitmap fill mode and choosing an Asset from the Asset panel.
5. IF the Server cannot locate an Asset file referenced in a loaded Project, THEN THE Editor SHALL display a placeholder on the Stage and report the missing Asset filename in a warning panel.

---

### Requirement 9: Audio Assets

**User Story:** As an animator, I want to place audio clips on the timeline and hear them during preview, so that I can synchronize sound with visual animation.

#### Acceptance Criteria

1. WHEN the user uploads a WAV, MP3, Ogg, FLAC, or M4A file, THE Server SHALL store the file as an Asset and register it in the Project.
2. THE Editor SHALL allow the user to place an Audio_Clip on a Scene or Symbol timeline from the Asset library, at the current Playhead position.
3. EACH Audio_Clip SHALL have a configurable start frame, end frame, and loop toggle.
4. WHILE Preview_Mode is active and the Playhead is within an Audio_Clip's frame span, THE Studio SHALL play the audio asset from the offset corresponding to the Playhead position.
5. WHEN the Playhead leaves an Audio_Clip's frame span, the user pauses Preview_Mode, or the Editor is hidden, THE Studio SHALL silence that Audio_Clip's output.
6. Authoring Scrubbing SHALL be silent; Audio_Clip playback SHALL begin only during active Preview_Mode playback.
7. IF an audio Asset fails to decode, THE Studio SHALL display an error notification and leave the Project unchanged.

---

### Requirement 10: Interactive Buttons and Input

**User Story:** As an interactive content author, I want buttons with multiple interaction triggers and declarative actions, so that I can build navigable, interactive content without writing code.

#### Acceptance Criteria

1. THE Editor SHALL allow the user to convert any selected Display_Object or group to a SimpleButton Symbol, naming it and adding it to the Symbol_Library.
2. THE SimpleButton Symbol SHALL have four named state Layers: Up, Over, Down, and Hit.
3. THE Editor SHALL support the following Interaction_Triggers on a button: click/tap (default), touch tap, directional swipe (minimum 28 screen pixels in the configured direction), key press, and key release.
4. THE Editor SHALL support the following Button_Action types on each trigger: go to scene by name, go to frame by number, play, stop, show element, hide element, toggle element visibility, and open URL.
5. WHEN Preview_Mode is active, THE Studio SHALL route pointer, touch, and keyboard events to authored buttons and execute their configured Button_Actions.
6. IN Preview_Mode, Tab navigation SHALL reach visible buttons and native text fields in document order; Enter or Space SHALL activate the focused button.
7. MULTIPLE simultaneous touch points SHALL each have independent capture and cancellation state.
8. A button with an invalid or missing action target SHALL display a validation warning in the editor and SHALL NOT cause an unhandled error in Preview_Mode.
9. WHEN Preview_Mode is active, THE Studio SHALL transition the SimpleButton Instance between Up, Over, and Down state artwork in response to pointer enter, pointer leave, and pointer down events.

---

### Requirement 11: Preview and Playback

**User Story:** As an animator, I want to preview my animation in the editor using the swooflib runtime, so that I can verify the final output without leaving the editor.

#### Acceptance Criteria

1. WHEN the user enters Preview_Mode, THE Studio SHALL construct a swooflib display tree from the current Project state and render it to the Stage Canvas using `swooflib.renderDisplayTree`.
2. WHILE Preview_Mode is active, THE Studio SHALL advance the display tree one frame at the Project's configured frame rate on each tick.
3. WHILE Preview_Mode is active, THE Studio SHALL pass MouseEvent and KeyboardEvent objects from the browser to the swooflib event system.
4. WHEN the user exits Preview_Mode, THE Studio SHALL restore the authoring view, leaving all Project data unchanged.
5. WHEN the user scrubs the Playhead while NOT in Preview_Mode, THE Editor SHALL render the Stage at the target frame deterministically, without executing any Button_Actions.
6. THE Studio SHALL complete each Preview_Mode frame render within 100 ms on a Stage up to 1920 × 1080 pixels.
7. THE Studio SHALL support Scene Transitions: cut (default), crossfade, or wipe right, with configurable duration in frames (1–600) and easing (linear, ease-in, ease-out, ease-in-out). THE transition SHALL freeze the outgoing Scene, reveal the destination at its configured start frame, and unblock input only when the transition completes.
8. WHEN a Scene navigation action fires during an active Transition, THE Studio SHALL cancel the current Transition and begin the new navigation immediately.
9. WHEN the user exits Preview_Mode, THE Studio SHALL restore the authoring Scene, selection, and Playhead position, discarding all preview-session state (visibility overrides, field values, transition state).

---

### Requirement 12: SWF Import

**User Story:** As a designer, I want to import an existing SWF file into the editor, so that I can migrate Flash content to the swoof format and continue editing it.

#### Acceptance Criteria

1. WHEN the user uploads a `.swf` file through the Editor, THE Server SHALL pass the file data to the swf2js `swf2js/parser` and `swf2js/decoder` modules to extract the SWF payload.
2. THE Server SHALL map SWF timeline frames, shapes, bitmaps, text fields, and symbol definitions to their equivalent Project JSON structures.
3. WHEN SWF import completes, THE Server SHALL return the populated Project JSON to the Editor and open it as a new Project.
4. THE Server SHALL map SWF features to Project JSON as follows: root timeline frames → Scene keyframes; DefineSprite → Symbol definition; solid fills and strokes → Shape fill/stroke; two-stop gradients → Gradient fill; bitmaps → Bitmap Assets; DefineEditText → TextField; DefineButton Up state → SimpleButton; DefineSound + StartSound → Audio_Clip; clipDepth masks → Mask references; blur/glow/drop-shadow filters → element effects; constant AVM1 stop/play/goto actions → Frame_Events; all other AVM1 bytecode → Script entries preserved at their attachment point with a readable JavaScript rendering.
5. IF a SWF tag or feature cannot be mapped, THE Server SHALL record it in the Import_Report with its feature name, occurrence count, and severity (approximated or dropped).
6. THE Editor SHALL display the Import_Report after import and keep it available until the Project is closed.
7. THE Server SHALL complete SWF import for files up to 100 MB (256 MB decompressed) within 30 seconds; files exceeding these limits SHALL be rejected with HTTP 413 and a clear message.
8. WHEN the user triggers Import SWF into library, THE Server SHALL add the converted Symbols and Assets to the current Project's Symbol_Library without replacing the existing Scenes.

---

### Requirement 13: Local Server

**User Story:** As a developer, I want to start the editor with a single npm command and access it in my browser, so that I can use the tool without a build step or external service.

#### Acceptance Criteria

1. THE Server SHALL start with the command `npm run studio` or `npx -p swf2js studio` and listen on TCP port 4810.
2. THE Server SHALL serve the Editor's HTML, CSS, and ES-module JavaScript files as static assets from the `studio/` directory.
3. THE Server SHALL expose a REST API for project CRUD operations: list projects, create project, read project by ID, update project by ID (with If-Match revision check), and delete project by ID.
4. THE Server SHALL expose a REST endpoint that accepts a multipart file upload and stores the file as an Asset in the Projects_Dir.
5. THE Server SHALL expose `POST /api/swf/open` to accept a `.swf` file upload and return a new Project created from the converted SWF. THE Server SHALL expose `POST /api/projects/:id/swf` to import a SWF file's symbol library into an existing Project without replacing its Scenes.
6. THE Server SHALL read the Projects_Dir path from an environment variable `SWOOF_PROJECTS_DIR` or a `--projects` command-line flag, defaulting to `./studio-projects` relative to the working directory if neither is set.
7. IF a REST API request references a project name that does not exist in the Projects_Dir, THEN THE Server SHALL respond with HTTP 404 and a JSON error body.
8. IF a REST API request body is malformed JSON or contains an invalid `.swoof` structure, THEN THE Server SHALL respond with HTTP 400 and a JSON error body describing the validation failure.
9. THE Server SHALL log each incoming HTTP request to stdout with the method, URL path, and response status code.
10. THE Server SHALL accept media uploads (images and audio) as raw request bodies with one file per request; accepted types are PNG, JPEG, GIF, WebP, AVIF, BMP, WAV, MP3, Ogg, FLAC, and M4A, identified by magic bytes.
11. THE Server SHALL store each uploaded Asset once per project identified by content hash (SHA-256); uploading identical bytes SHALL reuse the existing Asset file.
12. THE Server SHALL enforce a 50 MB per-media-file limit and reject uploads exceeding this with HTTP 413.
13. THE Server SHALL expose `GET /api/projects/:id/assets/:hash` to serve immutable Asset files with appropriate cache headers.
14. THE Server SHALL block path traversal in all filesystem operations and hide test files and server source from static serving.
15. THE Server SHALL expose `POST /api/preview` to accept a Project JSON body, compile it into a temporary HTML bundle via the swf2js transpile pipeline, and return a `{ url, notes }` response. THE Server SHALL expose `GET /api/preview/:token/` to serve the compiled preview bundle so the Editor can display it in an iframe.

---

### Requirement 14: Export

**User Story:** As a designer, I want to export my animation as a self-contained HTML bundle or as a downloadable project archive, so that I can deploy it to the web or share it with colleagues.

#### Acceptance Criteria

1. WHEN the user triggers HTML Bundle export, THE Server SHALL pass the active Project JSON through the swf2js transpile pipeline and return a self-contained HTML file to the browser as a download.
2. WHEN the user triggers Project JSON export, THE Editor SHALL offer the current Project's `.swoof` JSON file as a browser download without contacting the Server.
3. WHEN the user triggers ZIP Archive export, THE Server SHALL package the Project's `.swoof` file and all of its referenced Asset files into a single ZIP archive and return it to the browser as a download.
4. IF the HTML Bundle export fails due to a transpile error, THEN THE Server SHALL return HTTP 500 with a JSON body containing the error message.
5. THE Server SHALL complete ZIP Archive export for projects with up to 100 MB of total Asset data within 15 seconds.
6. WHEN exporting as an HTML Bundle, THE Studio SHALL use swf2js's existing transpile and emit pipeline so the published movie uses the same swooflib runtime as transpiled SWF movies.
7. The Export SHALL produce an Import_Report-equivalent listing features approximated or dropped during the export mapping, using the same format as the SWF Import_Report.
