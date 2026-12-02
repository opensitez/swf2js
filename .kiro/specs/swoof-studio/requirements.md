# Requirements Document

## Introduction

Swoof Studio is a Flash/Animate-style web animation editor delivered as a local Node.js server (`npm run swoof-studio` or `npx swoof-studio`). It opens in a browser at `http://localhost:4820`. The editor authors `.swoof` JSON project files containing stages, multi-scene timelines, named layers, nested symbol libraries, vector/bitmap/text objects, tweens, and interactive buttons. Rendering is handled by swooflib, the existing Flash-compatible Canvas 2D runtime in the same repository. The editor requires no build step and uses plain ES modules in the browser alongside a Node.js HTTP server.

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
- **Asset**: Any external file (PNG, JPEG, GIF, SWF) uploaded to the Server and stored alongside a Project.
- **Projects_Dir**: The configurable filesystem directory where the Server stores Project and Asset files.
- **Preview_Mode**: An in-editor playback mode that runs swooflib rendering and enables button interactions.
- **Scrubbing**: Manual dragging of the playhead through Timeline frames.
- **Frame_Label**: A named bookmark attached to a specific frame in a Timeline.
- **Playhead**: The current-frame cursor in the Timeline UI.
- **Transform**: Affine position, scale, and rotation applied to a Display_Object, backed by swooflib `Matrix`.
- **Color_Transform**: Per-channel multiply/offset color adjustment applied to an Instance, backed by swooflib `ColorTransform`.
- **Gradient**: A linear or radial color gradient used as a fill in a Shape.
- **swf2js**: The SWF parser and decoder in the sibling `src/` directory used for SWF import.
- **swooflib**: The Flash-compatible browser runtime in the sibling `swooflib/` directory used for Preview_Mode rendering.
- **HTML_Bundle**: A self-contained HTML/JS export produced by the swf2js transpile pipeline.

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

---

### Requirement 2: Stage and Canvas

**User Story:** As a designer, I want an interactive stage canvas with zoom, pan, rulers, grid, and snapping, so that I can position and align objects precisely.

#### Acceptance Criteria

1. THE Editor SHALL render the Stage as a Canvas element sized to the Project's width and height, centered in the stage view.
2. WHEN the user zooms the stage view, THE Editor SHALL scale the Canvas element and its overlays between 10% and 3200% of the nominal Stage size.
3. WHEN the user pans the stage view, THE Editor SHALL translate the Canvas element within the stage viewport.
4. THE Editor SHALL display horizontal and vertical rulers alongside the stage view, calibrated in Stage pixels at the current zoom level.
5. WHERE the grid is enabled, THE Editor SHALL render a pixel grid overlay on the stage view at the configured grid spacing.
6. WHERE snapping is enabled, THE Editor SHALL snap Display_Object positions to the nearest grid line when the user drags them.
7. WHEN the user clicks a Display_Object on the Stage, THE Editor SHALL display Transform handles (move, scale, rotate) around the selected object.
8. THE Editor SHALL support multi-select via rubber-band drag and shift-click, displaying a combined bounding box with Transform handles.
9. THE Editor SHALL provide alignment commands (align left, right, top, bottom, center horizontal, center vertical, distribute horizontally, distribute vertically) that operate on the current selection.
10. THE Stage SHALL display the background color defined in the Project's Stage settings.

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

---

### Requirement 5: Symbol Library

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

---

### Requirement 6: Text and Fonts

**User Story:** As a designer, I want to add and style text on the Stage, so that I can include labels, captions, and dynamic content in animations.

#### Acceptance Criteria

1. THE Editor SHALL support Static text fields that display fixed text content defined at authoring time.
2. THE Editor SHALL support Dynamic text fields that expose an instance name so that Button_Actions or Frame_Scripts can update the displayed text at runtime.
3. WHEN the user selects a TextField, THE Editor SHALL provide controls for font family, font size, text color, bold, italic, and horizontal alignment (left, center, right).
4. THE TextField SHALL support multi-line text with automatic line wrapping at the field's configured width.
5. THE Editor SHALL pass all TextField properties to the swooflib `TextField` and `TextFormat` APIs when rendering in Preview_Mode.

---

### Requirement 7: Bitmap Assets

**User Story:** As a designer, I want to import and place raster images on the Stage, so that I can include photographs and pre-rendered artwork in animations.

#### Acceptance Criteria

1. WHEN the user uploads a PNG, JPEG, or GIF file, THE Server SHALL store the file in the Projects_Dir alongside the active Project and register the file as an Asset in the Project JSON.
2. WHEN the user places a Bitmap Asset on the Stage, THE Editor SHALL create a Bitmap Display_Object referencing that Asset's filename.
3. THE Editor SHALL allow the user to scale, rotate, and flip a Bitmap Display_Object using Transform handles.
4. THE Editor SHALL allow the user to use a Bitmap Asset as a fill source inside a Shape by selecting bitmap fill mode and choosing an Asset from the Asset panel.
5. IF the Server cannot locate an Asset file referenced in a loaded Project, THEN THE Editor SHALL display a placeholder on the Stage and report the missing Asset filename in a warning panel.

---

### Requirement 8: Interactive Buttons

**User Story:** As an interactive content author, I want to convert objects to SimpleButton symbols with multi-state artwork and declarative actions, so that I can build interactive navigation without writing code.

#### Acceptance Criteria

1. THE Editor SHALL allow the user to convert any selected Display_Object or group to a SimpleButton Symbol, naming it and adding it to the Symbol_Library.
2. THE SimpleButton Symbol SHALL have four named state Layers within its Symbol timeline: Up, Over, Down, and Hit.
3. THE Editor SHALL allow the user to place and edit distinct Display_Objects in each of the four state Layers of a SimpleButton Symbol.
4. THE Editor SHALL allow the user to assign one or more Button_Actions to a SimpleButton Instance, stored as an array of action descriptors in the Project JSON.
5. THE Editor SHALL support the following Button_Action types: go to scene by name, go to frame by number, play, stop, and open URL.
6. WHILE Preview_Mode is active, THE Studio SHALL execute the configured Button_Actions when the user clicks a SimpleButton Instance on the Stage.
7. WHILE Preview_Mode is active, THE Studio SHALL transition the SimpleButton Instance between Up, Over, and Down state artwork in response to mouse enter, mouse leave, and mouse down events.

---

### Requirement 9: Preview and Playback

**User Story:** As an animator, I want to preview my animation in the editor using the swooflib runtime, so that I can verify the final output without leaving the editor.

#### Acceptance Criteria

1. WHEN the user enters Preview_Mode, THE Studio SHALL construct a swooflib display tree from the current Project state and render it to the Stage Canvas using `swooflib.renderDisplayTree`.
2. WHILE Preview_Mode is active, THE Studio SHALL advance the display tree one frame at the Project's configured frame rate on each tick.
3. WHILE Preview_Mode is active, THE Studio SHALL pass MouseEvent and KeyboardEvent objects from the browser to the swooflib event system.
4. WHEN the user exits Preview_Mode, THE Studio SHALL restore the authoring view, leaving all Project data unchanged.
5. WHEN the user scrubs the Playhead while NOT in Preview_Mode, THE Editor SHALL render the Stage at the target frame deterministically, without executing any Button_Actions.
6. THE Studio SHALL complete each Preview_Mode frame render within 100 ms on a Stage up to 1920 × 1080 pixels.

---

### Requirement 10: SWF Import

**User Story:** As a designer, I want to import an existing SWF file into the editor, so that I can migrate Flash content to the swoof format and continue editing it.

#### Acceptance Criteria

1. WHEN the user uploads a `.swf` file through the Editor, THE Server SHALL pass the file data to the swf2js `src/parser` and `src/decoder` modules to extract the SWF payload.
2. THE Server SHALL map SWF timeline frames, shapes, bitmaps, text fields, and symbol definitions to their equivalent Project JSON structures.
3. WHEN SWF import completes, THE Server SHALL return the populated Project JSON to the Editor and open it as a new Project.
4. IF a SWF tag or feature cannot be mapped to a supported Project JSON structure, THEN THE Server SHALL record a human-readable description of the skipped item in an import report.
5. WHEN SWF import completes, THE Editor SHALL display the import report, listing each approximated or dropped item by SWF tag type and frame number.
6. THE Server SHALL complete SWF import for files up to 50 MB within 30 seconds.

---

### Requirement 11: Local Server

**User Story:** As a developer, I want to start the editor with a single npm command and access it in my browser, so that I can use the tool without a build step or external service.

#### Acceptance Criteria

1. THE Server SHALL start with the command `npm run swoof-studio` or `npx swoof-studio` and listen on TCP port 4820.
2. THE Server SHALL serve the Editor's HTML, CSS, and ES-module JavaScript files as static assets from the `studio/` directory.
3. THE Server SHALL expose a REST API for project CRUD operations: list projects, create project, read project by name, update project by name, and delete project by name.
4. THE Server SHALL expose a REST endpoint that accepts a multipart file upload and stores the file as an Asset in the Projects_Dir.
5. THE Server SHALL expose a REST endpoint that accepts a `.swf` file upload and returns the parsed Project JSON as the response body.
6. THE Server SHALL read the Projects_Dir path from an environment variable `SWOOF_PROJECTS_DIR`, defaulting to `./projects` relative to the working directory if the variable is not set.
7. IF a REST API request references a project name that does not exist in the Projects_Dir, THEN THE Server SHALL respond with HTTP 404 and a JSON error body.
8. IF a REST API request body is malformed JSON or contains an invalid `.swoof` structure, THEN THE Server SHALL respond with HTTP 400 and a JSON error body describing the validation failure.
9. THE Server SHALL log each incoming HTTP request to stdout with the method, URL path, and response status code.

---

### Requirement 12: Export

**User Story:** As a designer, I want to export my animation as a self-contained HTML bundle or as a downloadable project archive, so that I can deploy it to the web or share it with colleagues.

#### Acceptance Criteria

1. WHEN the user triggers HTML Bundle export, THE Server SHALL pass the active Project JSON through the swf2js transpile pipeline and return a self-contained HTML file to the browser as a download.
2. WHEN the user triggers Project JSON export, THE Editor SHALL offer the current Project's `.swoof` JSON file as a browser download without contacting the Server.
3. WHEN the user triggers ZIP Archive export, THE Server SHALL package the Project's `.swoof` file and all of its referenced Asset files into a single ZIP archive and return it to the browser as a download.
4. IF the HTML Bundle export fails due to a transpile error, THEN THE Server SHALL return HTTP 500 with a JSON body containing the error message.
5. THE Server SHALL complete ZIP Archive export for projects with up to 100 MB of total Asset data within 15 seconds.
