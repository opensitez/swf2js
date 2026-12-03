# swooflib Developer Guide

## What this library is

`swooflib/` is the browser-side Flash API compatibility runtime used by Swoof's generated movie bundles. Its ES modules can also be used directly to author browser movies from code: construct display objects, draw vector artwork, add text, update transforms over time, and render to a canvas.

The library provides the Flash-style building blocks, not a complete authoring application. A direct-authored movie owns its scene model, frame evaluation, playback loop, scene transitions, browser input wiring, and asset loading. The examples below show that division explicitly; imports describe the current source modules and are not a versioned public SDK contract.

## Capability map

| Area | Main modules | What is available |
|---|---|---|
| Display tree | `display.js`, `graphics.js` | `DisplayObject`, `DisplayObjectContainer`, `InteractiveObject`, `Shape`, `Sprite`; transforms, child ordering, bounds, and hit testing |
| Vector graphics | `graphics.js` | Fill/stroke, rectangles, circles, ellipses, rounded rectangles, paths, quadratic/cubic curves, triangles, gradients, and bitmap fills |
| Text | `text-field.js`, `text.js`, `text-paint.js` | `TextField`, `TextFormat`, `Font`, style sheets, text metrics, layout, and painting |
| Input and events | `events.js`, `input.js`, `pointer-bridge.js`, `stage.js` | Event dispatch, mouse/pointer, touch, keyboard, focus, button states, and drag helpers |
| Timelines and buttons | `loader.js`, `boot.js` | `MovieClip` playback/navigation methods, scenes/frame labels, `SimpleButton`, and the compiled SWF timeline engine |
| Rendering | `render.js` | Canvas display-tree painting, transforms, masks, and effects; primarily runtime infrastructure |
| Other Flash APIs | `geom.js`, `bitmap.js`, `sound.js`, `filters.js`, `system.js`, and related modules | Geometry, bitmap data, audio, filters, timers, loading, and Flash API compatibility |

## Directly authoring a movie with Swoof

A useful direct-authored movie has four parts: a canvas host, a display tree, a scene/frame model, and input actions. `swooflib` provides the display objects and renderer; the movie's own code decides what each frame means and what interactions do.

For example, with an HTML canvas and module entry (`<canvas id="stage" width="640" height="360"></canvas>` and `<script type="module" src="./movie.js"></script>`), this module creates a small two-scene movie with vector art, text, looping motion, and a clickable scene transition. The imports assume the authoring module is next to the `swooflib/` directory; adjust relative paths for your project.

```js
import { Sprite, Shape } from './swooflib/graphics.js';
import { renderDisplayTree } from './swooflib/render.js';
import { TextField } from './swooflib/text-field.js';
import { TextFormat } from './swooflib/text.js';

const canvas = document.querySelector('#stage');
if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing #stage canvas');
const ctx = canvas.getContext('2d');
if (!ctx) throw new Error('Canvas 2D context is unavailable');

const width = 640;
const height = 360;
const fps = 24;
const frameCount = 48;
canvas.width = width;
canvas.height = height;

function makeButton(label) {
  const button = new Sprite();
  button.graphics.beginFill(0x244c70);
  button.graphics.lineStyle(2, 0x9bdcff);
  button.graphics.drawRoundRect(0, 0, 180, 48, 12, 12);
  button.graphics.endFill();

  const text = new TextField();
  text.text = label;
  text.defaultTextFormat = new TextFormat('Arial', 20, 0xffffff);
  text.width = 180;
  text.height = 48;
  text.selectable = false;
  button.addChild(text);
  return button;
}

const titleScene = new Sprite();
const title = new TextField();
title.text = 'A Swoof-authored movie';
title.defaultTextFormat = new TextFormat('Arial', 28, 0xffffff);
title.width = 520;
title.height = 48;
title.x = 48;
title.y = 48;
titleScene.addChild(title);

const startButton = makeButton('Start');
startButton.x = 48;
startButton.y = 130;
titleScene.addChild(startButton);

const playScene = new Sprite();
const ball = new Shape();
ball.graphics.beginFill(0x40d8a0);
ball.graphics.drawCircle(0, 0, 22);
ball.graphics.endFill();
ball.y = 180;
playScene.addChild(ball);

const backButton = makeButton('Back to title');
backButton.x = 24;
backButton.y = 24;
playScene.addChild(backButton);

const scenes = new Map([
  ['title', titleScene],
  ['play', playScene],
]);
let activeScene = 'title';
let sceneStartedAt = performance.now();

function enterScene(sceneId) {
  activeScene = sceneId;
  sceneStartedAt = performance.now();
}

function renderFrame(sceneId, frame) {
  const t = frame / frameCount;
  ball.x = 80 + 460 * t;
  ball.y = 180 + Math.sin(t * Math.PI * 2) * 55;
  ball.rotation = 360 * t;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#101820';
  ctx.fillRect(0, 0, width, height);
  renderDisplayTree(ctx, scenes.get(sceneId), 0);
}

function stagePoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * width / rect.width,
    y: (event.clientY - rect.top) * height / rect.height,
  };
}

canvas.addEventListener('pointerup', event => {
  const point = stagePoint(event);
  if (activeScene === 'title' && startButton.hitTestPoint(point.x, point.y, true)) {
    enterScene('play');
  } else if (activeScene === 'play' && backButton.hitTestPoint(point.x, point.y, true)) {
    enterScene('title');
  }
});

function tick(now) {
  const frame = Math.floor((now - sceneStartedAt) * fps / 1000) % frameCount;
  renderFrame(activeScene, frame);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
```

This example intentionally uses a small app-owned scene map and frame evaluator rather than pretending a fresh `MovieClip` already has authored frames. For a real movie, move the scene definitions and keyframes into data, use stable IDs for symbols and instances, and make one deterministic `renderFrame(scene, frame)` function serve both playback and timeline scrubbing. Use `SimpleButton` when you need Flash-style visual states; the example uses native pointer events plus Swoof hit testing so the host/input boundary stays visible.

## Broader Flash API surface

The builtins catalog in `flash.js` exposes compatibility packages for generated movies. The main surface includes:

| Package | Representative classes and features |
|---|---|
| `flash.display` | `Stage`, `DisplayObject`, containers, `Sprite`, `Shape`, `MovieClip`, `SimpleButton`, `Bitmap` / `BitmapData`, `Loader` |
| `flash.geom` | `Point`, `Rectangle`, `Matrix`, `ColorTransform`, `Transform`, `Vector3D`, `Matrix3D`, perspective projection |
| `flash.events` | `EventDispatcher`, lifecycle/frame events, mouse, touch, keyboard, focus, progress, IO, and gesture events |
| `flash.text` | `TextField`, `TextFormat`, `Font`, styles, metrics, and `flash.text.engine` text-layout classes |
| `flash.media` | `Sound`, `SoundChannel`, `SoundMixer`, `SoundTransform`, and ID3 metadata |
| `flash.filters` | Blur, glow, shadow, bevel, gradient, color-matrix, convolution, and displacement filters |
| `flash.utils` | `ByteArray`, `Dictionary`, `Timer`, `getTimer`, and typed `Vector` support |
| `flash.net` | `URLLoader`, `URLRequest`, `URLVariables`, `Socket`, `SharedObject`, `LocalConnection`, and URL navigation |
| `flash.system` / `flash.ui` / `flash.xml` | Capabilities/security/application domains; keyboard/mouse/multitouch/context menus; XML/XMLList helpers |

This is a compatibility surface, not a promise that every API behaves exactly like Adobe Flash or is equally useful outside generated movies. Browser security, browser codecs, and host initialization still apply. For exact names and behavior, `flash.js` declares the package catalog; individual modules contain implementation details.

## Creating display objects

The source modules expose named ES-module classes. For example, an app can construct a display tree and vector object like this:

```js
import { Sprite, Shape } from './swooflib/graphics.js';

const root = new Sprite();
const box = new Shape();

box.graphics.beginFill(0x2080e0);
box.graphics.lineStyle(2, 0x102030);
box.graphics.drawRect(0, 0, 120, 80);
box.graphics.endFill();
box.x = 24;
box.y = 32;

root.addChild(box);
```

`Graphics` also provides `drawCircle`, `drawEllipse`, `moveTo`, `lineTo`, `curveTo`, `cubicCurveTo`, `drawPath`, fill/stroke controls, and `getBounds` / `containsPoint` helpers. See `graphics.js` for the precise current method signatures and path command behavior.

Text can be represented with `TextField` and `TextFormat`:

```js
import { TextField } from './swooflib/text-field.js';
import { TextFormat } from './swooflib/text.js';

const label = new TextField();
label.text = 'Hello';
label.defaultTextFormat = new TextFormat('Arial', 24, 0xffffff);
label.width = 180;
label.height = 40;
root.addChild(label);
```

These snippets build display objects only. They do not mount a stage, connect a canvas, or start rendering.

## Rendering an app-owned scene

`renderDisplayTree(ctx, root, depth)` in `render.js` paints a display tree into a Canvas 2D context. It is a low-level renderer entry, not a complete stage/application host. A small app can own the canvas and render loop:

```js
import { Sprite, Shape } from './swooflib/graphics.js';
import { renderDisplayTree } from './swooflib/render.js';

const canvas = document.querySelector('#stage');
const ctx = canvas.getContext('2d');
const root = new Sprite();
const dot = new Shape();

dot.graphics.beginFill(0x20c080);
dot.graphics.drawCircle(0, 0, 20);
dot.graphics.endFill();
root.addChild(dot);

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  renderDisplayTree(ctx, root, 0);
}

draw();
```

The renderer does not clear the canvas or create the canvas element. Set its backing width/height to the authored stage size; CSS may scale the canvas to fit the page. If the editor adds device-pixel-ratio scaling, keep the resulting context transform consistent when clearing and rendering.

The classes are useful for drawing and hit testing, but `renderDisplayTree` currently exposes a low-level renderer signature. Prefer wrapping it in an app-owned `renderFrame()` or a future documented host facade instead of scattering calls to it through UI components.

## Coordinates and drawing conventions

- For app-authored display objects, use stage pixels. `x` and `y` are local to the parent; children are painted in container order, so later children appear above earlier ones.
- `scaleX` and `scaleY` are multipliers (`1` means authored size); `rotation` is in degrees. Use the display object's transform APIs when a full matrix is needed.
- `Shape` is a leaf with a `graphics` object. `Sprite` is a container with both `graphics` and child objects.
- Fill and stroke settings are drawing commands: set them before drawing the path they style. `beginFill(color, alpha)` and `lineStyle(width, color, alpha, ...)` use numeric RGB colors and optional alpha.
- `moveTo` starts a path; `lineTo` adds a straight segment; `curveTo(cx, cy, x, y)` adds a quadratic segment; `cubicCurveTo(c1x, c1y, c2x, c2y, x, y)` adds a cubic segment. For simple closed shapes, prefer a convenience primitive such as `drawRect`, `drawCircle`, or `drawEllipse`.
- `drawPath(commands, data, winding)` consumes command-specific coordinate pairs. A quadratic command consumes its control point and endpoint; a cubic command consumes two control points and an endpoint. There is no public close-path command: a filled Canvas path closes implicitly, but to close its stroke, add a final line back to the first point.
- `Graphics.clear()` removes recorded drawing commands. Redraw a changed shape by clearing and issuing its fill/stroke/path commands again.
- `Graphics.getBounds()` and `containsPoint()` can support selection and hit-testing, but hit testing depends on browser Canvas/`Path2D` capabilities and is not a substitute for validating editor-specific selection behavior.

For paths built from command arrays, the command enum is `GraphicsPathCommand` and the fill rule is `GraphicsPathWinding`. This makes the data layout explicit:

```js
import { GraphicsPathCommand as Cmd, GraphicsPathWinding as Winding } from './swooflib/graphics.js';

box.graphics.beginFill(0xf0a030);
box.graphics.lineStyle(2, 0x402010);
box.graphics.drawPath(
  [Cmd.MOVE_TO, Cmd.LINE_TO, Cmd.CUBIC_CURVE_TO, Cmd.LINE_TO, Cmd.LINE_TO],
  [0, 0, 60, 0, 80, 0, 100, 30, 120, 40, 120, 80, 0, 80, 0, 0],
  Winding.NON_ZERO
);
box.graphics.endFill();
```

The final line returns to the start, closing both fill and stroke. For simple rectangles/circles, prefer the convenience methods over hand-authored command arrays.

## Transform composition and visual effects

Every `DisplayObject` has parent-local `x` / `y`, `scaleX` / `scaleY`, `rotation` (degrees), `alpha`, `visible`, and a `transform`. Parent and child transforms compose; the display list order determines which sibling draws on top. Animate these properties when only an object's pose changes instead of rebuilding its `Graphics`.

For a full affine transform, assign a `Matrix` to `transform.matrix`. Its fields map local points as `x' = a*x + c*y + tx`, `y' = b*x + d*y + ty`. Avoid mixing repeated matrix assignment with separate `x` / `scale` / `rotation` updates on the same object; choose one representation for the evaluated pose.
The convenience `DisplayObject.rotation` property is in degrees; `Matrix.rotate(angle)` takes radians.

```js
import { ColorTransform, Matrix, Rectangle } from './swooflib/geom.js';
import { GlowFilter } from './swooflib/filters.js';

symbol.transform.matrix = new Matrix(1.1, 0.15, -0.15, 1.1, 200, 100);
symbol.alpha = 0.9;
symbol.transform.colorTransform = new ColorTransform(1, 1, 1, 1, 0, 8, 24, 0);
symbol.filters = [new GlowFilter(0x40d8a0, 0.8, 10, 10, 1.5)];
symbol.scrollRect = new Rectangle(0, 0, 160, 90);
```

`ColorTransform` applies per-channel multipliers and offsets; `alpha` is a convenient alpha-multiplier property. `mask`, `scrollRect`, `blendMode`, and filters can shape or composite a display subtree. The Canvas renderer may rasterize effects through offscreen surfaces, so filters and complex masks can cost more than simple transforms. `Matrix3D` and `PerspectiveProjection` are also available, but this is still a Canvas renderer, not a GPU 3D scene engine; validate the result and cost in the target browser.

The filter classes include `BlurFilter`, `DropShadowFilter`, `GlowFilter`, `BevelFilter`, `GradientGlowFilter`, `GradientBevelFilter`, `ColorMatrixFilter`, `ConvolutionFilter`, and `DisplacementMapFilter`. Assign a list to `displayObject.filters`; filter parameters and fidelity are implementation-specific, so check the corresponding class in `filters.js` and verify the actual rendered result.

Use `localToGlobal()` and `globalToLocal()` when converting coordinates between a nested symbol and the stage. Pointer coordinates passed to `hitTestPoint()` are stage/global coordinates. A transformed parent affects both drawing and hit testing.

## Writing animation in code

For an app-owned scene, keep the authored data separate from runtime display instances. Evaluate the requested frame into object properties, then render the display tree. The following illustrates a two-second looping motion; it is not a `MovieClip` timeline:

```js
const fps = 24;
const frameCount = 48;
const startedAt = performance.now();

function renderFrame(frame) {
  const t = frame / (frameCount - 1);
  dot.x = 30 + 300 * t;
  draw();
}

function tick(now) {
  const frame = Math.floor(((now - startedAt) * fps / 1000) % frameCount);
  renderFrame(frame);
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);
```

For keyframes, interpolate properties explicitly in the app's evaluator:

```js
const lerp = (a, b, t) => a + (b - a) * t;

function evaluateMotion(frame) {
  const t = Math.max(0, Math.min(1, (frame - 12) / (36 - 12)));
  dot.x = lerp(40, 400, t);
  dot.y = lerp(180, 90, t);
  dot.rotation = lerp(0, 360, t);
  dot.alpha = lerp(1, 0.25, t);
}
```

For an editor, use a deterministic evaluator that takes a scene and frame number. Scrubbing should call that evaluator directly; playback should advance a frame clock at the document's frame rate and call the same evaluator. Keep play/pause/seek, interpolation, looping, and scene transitions in the app/player layer unless a future swooflib API explicitly owns them. Decide explicitly whether values outside keyframe spans hold, disappear, or continue; the library does not choose this policy for an authoring document.

When repeatedly updating vector geometry, decide whether to mutate transforms or rebuild `Graphics` commands. Rebuilding commands is straightforward but costs more; changing `x`, `y`, scale, rotation, or alpha keeps the drawing commands intact. For many authored objects, maintain an ID-to-display-object map so each evaluated frame updates existing instances rather than recreating the whole display tree.

## Easing and scene transitions

Swoof does not provide a general tween/easing engine or a generic scene-transition controller. Some generated movies include their own tween or transition logic; that behavior belongs to the movie code. For a direct-authored movie, calculate eased values in the same frame evaluator used by playback and scrubbing:

```js
const clamp01 = value => Math.max(0, Math.min(1, value));
const smoothstep = value => value * value * (3 - 2 * value);

function evaluateTween(frame, object, from, to, firstFrame, lastFrame) {
  const raw = clamp01((frame - firstFrame) / (lastFrame - firstFrame));
  const t = smoothstep(raw);
  object.x = from.x + (to.x - from.x) * t;
  object.y = from.y + (to.y - from.y) * t;
  object.rotation = from.rotation + (to.rotation - from.rotation) * t;
  object.alpha = from.alpha + (to.alpha - from.alpha) * t;
}
```

Scene navigation and visual transitions are separate concerns. A click can change the active scene immediately, as in the direct-authoring example. A fade-through-color can use a full-stage overlay: fade it in, switch scenes at the midpoint, then fade it out.

```js
const curtain = new Shape();
curtain.graphics.beginFill(0x000000);
curtain.graphics.drawRect(0, 0, stageWidth, stageHeight);
curtain.graphics.endFill();

function renderFadeFrame(progress, fromId, toId) {
  const t = Math.max(0, Math.min(1, progress));
  const sceneId = t < 0.5 ? fromId : toId;
  curtain.alpha = t < 0.5 ? t * 2 : (1 - t) * 2;
  clearStage();
  renderDisplayTree(ctx, scenes.get(sceneId), 0);
  renderDisplayTree(ctx, curtain, 0);
}
```

`clearStage`, `scenes`, `ctx`, and the stage dimensions belong to the movie host. A true cross-fade between opaque scenes requires drawing them to separate layers and compositing those layers; changing `DisplayObject.alpha` alone is not a timeline transition engine. A wipe can be authored with a moving mask or `scrollRect`; Swoof supplies those display features, but not preset fade/wipe transitions. Keep scene changes, duration, interruption policy, and cleanup in the app's player.

For a transpiled movie, `MovieClip.gotoAndPlay()` / `gotoAndStop()` navigate the attached movie timeline and frame labels. They do not create an app-level scene system or apply a visual transition effect. A newly constructed `MovieClip` has no authored frame sequence until a timeline is attached.

## Events, input, and buttons

Display objects inherit event-dispatch behavior. The runtime includes `MouseEvent`, `TouchEvent`, `KeyboardEvent`, and focus events. `InteractiveObject` supports mouse and focus-related properties; `SimpleButton` supports up, over, down, and hit-test states. `Sprite` also has mouse/touch drag methods.

An event listener can be registered on an object:

```js
import { MouseEvent } from './swooflib/events.js';

box.addEventListener(MouseEvent.CLICK, onBoxClick);
```

Common Flash event type values include `click`, `mouseDown`, `mouseUp`, `mouseMove`, `rollOver`, and `rollOut`; use the constants on `MouseEvent` rather than guessing event strings. `EventDispatcher` supports add/remove listeners, capture/bubble phases, listener priority, and dispatch.

Receiving browser input requires the display tree to be connected to the runtime's stage, canvas, and pointer binding. Merely creating a `Sprite` or registering a listener does not wire native browser events. The current binding helpers are runtime infrastructure; use them through an adapter rather than calling internal input functions as an app API.

If an app owns pointer handling, convert CSS coordinates to the canvas backing-stage coordinates before hit testing:

```js
function stagePoint(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * canvas.width / rect.width,
    y: (event.clientY - rect.top) * canvas.height / rect.height,
  };
}

canvas.addEventListener('pointerup', event => {
  const point = stagePoint(event, canvas);
  if (box.hitTestPoint(point.x, point.y, true)) {
    // Invoke the app/editor action for this object in preview mode.
  }
});
```

This assumes the canvas content fills its CSS rectangle. If the stage is letterboxed inside a wrapper or transformed separately, convert against the actual stage-content rectangle instead. `hitTestPoint` takes global/stage coordinates; it accounts for the object's display-tree transforms.

For keyboard controls in a directly authored app, the host can map native browser keys to movie actions:

```js
window.addEventListener('keydown', event => {
  if (event.code === 'Space') {
    event.preventDefault();
    player.togglePlayback();
  }
});
```

`KeyboardEvent` and `TouchEvent` are Swoof event classes for a connected runtime/input bridge; they do not automatically subscribe a standalone app to `window` keyboard events. Pointer Events provide a convenient browser-side path for mouse, pen, and touch when the app owns the host.

`SimpleButton` is a display object with separate `upState`, `overState`, `downState`, and optional `hitTestState` display objects. It does not itself define an app action such as “go to scene B”; attach event behavior in the movie/app layer. For a custom editor, keep pointer gestures in two modes: edit mode selects/manipulates objects; preview mode dispatches authored interactions.

`Sprite.startDrag(lockCenter, bounds)` / `stopDrag()` and `startTouchDrag(id, lockCenter, bounds)` / `stopTouchDrag(id)` are available, but require the runtime's input bridge to be active.

## Scenes, button actions, sprites, and transforms

The answer depends on whether the content is a transpiled SWF movie or a new app-authored scene:

| Capability | Transpiled SWF movie | App/editor-authored content |
|---|---|---|
| Scenes | SWF scene metadata is available on a host-timeline `MovieClip`; `gotoAndPlay` / `gotoAndStop` accept a frame and scene, and `nextScene` / `prevScene` are implemented. | `swooflib` does not provide a general scene collection/controller. Keep scenes and the active-scene state in the app/editor. |
| Clickable buttons | Decoded SWF button and clip actions are passed to the compiled runtime and can execute as part of the movie. | `SimpleButton` provides visual states and hit testing, but does not contain a destination/action property. Attach a click listener and call the app's own scene controller. |
| Input dispatch | The generated movie host connects stage, canvas, pointer/keyboard handling, hit testing, and compiled actions. | Display objects and event classes exist, but a standalone app must connect a stage/input host or provide its own browser-event adapter. |
| Sprites | Authored SWF sprites become nested display/timeline content in the movie runtime. | `Sprite` is a container with vector graphics and child objects; use it to group objects or build reusable display subtrees. |
| Transforms | SWF placements and ActionScript transforms are applied by the movie runtime. | `DisplayObject` properties and `Transform` support app-side transforms; the app updates them from its own animation state. |

For an SWF-hosted movie, a root `MovieClip` delegates these calls to the attached host timeline:

```js
root.gotoAndStop(12, 'Scene 2');
root.gotoAndPlay(1, 'Scene 1');
root.nextScene();
```

These are Flash movie-timeline operations, not a way to create scenes in a fresh `MovieClip`. A new `MovieClip` starts with one frame and its default scene metadata; it needs a host/local timeline before those calls can change authored visual frames.

For app-authored content, compose objects with `Sprite`, and use a `SimpleButton` for a multi-state control:

```js
import { Sprite } from './swooflib/graphics.js';
import { SimpleButton } from './swooflib/loader.js';
import { MouseEvent } from './swooflib/events.js';

const sceneRoot = new Sprite();
const button = new SimpleButton();
button.upState = makeButtonArtwork('OPEN');
button.overState = makeButtonArtwork('OPEN');
button.downState = makeButtonArtwork('OPEN');
button.hitTestState = makeButtonArtwork('OPEN');
button.addEventListener(MouseEvent.CLICK, () => showScene('details'));
sceneRoot.addChild(button);
```

`makeButtonArtwork` and `showScene` above are app functions, not swooflib APIs. The button will only receive browser clicks after the app has connected its display tree to an input-capable stage/host. If only one visual state is needed, a `Sprite` or `Shape` with an event listener may be enough.

For transforms, `x` and `y` are parent-local coordinates; `scaleX` / `scaleY` are multipliers (normally `1` is unchanged size); `rotation` is in degrees. Child transforms compose with their parent's transform. Set a `DisplayObject`'s `transform.matrix` when an authored affine matrix is more convenient. Hit testing uses the display tree's transforms; pass stage/global coordinates to `hitTestPoint`.

In short: swooflib supplies sprites, transforms, button visuals, and Flash event types. In generated movies, the bundle and movie host provide compiled scene/button behavior. In a directly authored movie, scene definitions, button destinations, and general control flow belong to the movie code you write.

## Audio and sound design

The direct modules expose `Sound`, `SoundChannel`, `SoundTransform`, and `SoundMixer` from `sound.js`. Use `Sound.load(url)` for an external audio resource, then call `play()` in response to a user action so browser autoplay policies are satisfied. `play(startTimeMs, loops, transform)` returns a channel that can be stopped, inspected through `position`, and given its own volume/pan transform. `Sound.start(secondsOffset, loops)` uses seconds for the offset; `Sound.play()` uses milliseconds.

```js
import { Sound, SoundTransform } from './swooflib/sound.js';
import { IOErrorEvent } from './swooflib/events.js';

const music = new Sound();
music.addEventListener(IOErrorEvent.IO_ERROR, event => {
  console.error(`Could not load music: ${event.text}`);
});
music.load('./assets/music.mp3');

let musicChannel = null;
function startMusicFromUserAction() {
  musicChannel?.stop();
  musicChannel = music.play(0, 0, new SoundTransform(0.35, 0));
}

function updateMusicFade(progress) {
  if (musicChannel) musicChannel.soundTransform.volume = 0.35 * (1 - progress);
}

function stopMovieAudio() {
  musicChannel?.stop();
  musicChannel = null;
  music.close();
}
```

Attach `startMusicFromUserAction` to a click/tap/keyboard action; do not start playback automatically on page load. Handle `IOErrorEvent.IO_ERROR` for load failures and `Event.SOUND_COMPLETE` on a channel when completion matters. `SoundTransform.volume` and `pan` control a channel; `SoundMixer.soundTransform` and `SoundMixer.stopAll()` control global playback. Stop channels and close resources when their scene/player is disposed. Generated output keeps audio assets alongside movie metadata and code; direct-authored movies should own an explicit asset map and decide which scene starts/stops each channel.

## Bitmaps, masks, and runtime services

- **Raster content:** `BitmapData` is a mutable, canvas-backed pixel buffer; `Bitmap` displays it. `Graphics.beginBitmapFill()` uses bitmap data as a fill. External image fetch/decode and disposal should be owned by the movie host or an explicit asset manager.
- **Clipping and effects:** a display object can use `mask`, `scrollRect`, `filters`, and blend-mode state. These are useful for wipes, portals, glows, shadows, and compositing. Complex effects can allocate/rasterize offscreen canvases, so profile them on the target stage size.
- **Stage and input:** the runtime exposes stage size, frame rate, scale mode, alignment, and quality. Generated output configures these in its host; a direct movie should define authored dimensions and manage its own CSS scaling, resize handling, and pointer-to-stage conversion.
- **Utilities and loading:** `Timer`, `ByteArray`, `Dictionary`, `Loader`, `URLLoader`, and related Flash compatibility classes are available through the runtime catalog. For new browser-authored content, prefer browser-native asset/network APIs when they fit, and use these compatibility classes only after checking their browser and host requirements.

## Timelines and playback

`MovieClip` has `play()`, `stop()`, `gotoAndPlay()`, `gotoAndStop()`, `nextFrame()`, and `prevFrame()` methods. For SWF-authored movies these methods are connected to the runtime timeline created by `boot.js`.

`MovieClip` starts with one frame. Its playback methods only advance visible content when a local or host timeline has been attached; calling `play()` on a newly constructed clip does not create animation data. `addFrameScript(frameIndex0, fn, ...)` registers callbacks using zero-based frame indexes, unlike the usual one-based `currentFrame`.

The host timeline engine consumes compiled movie data and button-action tables. It is not a general timeline engine for arbitrary editor-authored keyframes or tweens. An editor/app with its own scene model should own frame evaluation, tween interpolation, playback state, and scene navigation, then adapt the evaluated state to display objects.

Complex movies in the generated output use more than a flat list of drawings: there are root and nested timelines, reusable symbols, named instances, frame/label navigation, and scripts that respond to input or create and remove display objects. For direct authoring, model those as your own scenes, symbols, frame data, and actions, then instantiate/update Swoof display objects. Do not try to encode all behavior as static frame records.

## Learning from the generated movies

The files under [`Swf/`](../Swf/) are generated movies, intentionally useful as references for how Swoof is used in complete, complex browser movies; they are not original SWF inputs. A generated movie commonly has an HTML stage, a copy of the `swoof/` runtime, a `bundle.js`, `timeline-data.js`, and an `assets/` directory. Together these show the output contract and runtime patterns:

- **Stage contract:** dimensions, frame rate, background, and stage wrapping are explicit. Preserve one authored coordinate space and scale the canvas separately for display.
- **Display list:** frames place symbols at depths, with transforms, names, and removals. In direct code, use stable instance IDs and explicit child ordering rather than generated character IDs.
- **Reusable artwork:** complex content is grouped into nested sprites/clips with their own timelines. In direct code, make `Sprite` factory functions or symbol classes and compose them into scene roots.
- **Timeline behavior:** root and nested playheads, labels, frame callbacks, and navigation work together. In direct code, represent this as scene/frame data and a deterministic evaluator; use labels or symbolic IDs rather than scattering magic frame numbers.
- **Transitions and poses:** movie logic navigates labels/scenes, responds to button states, and changes position, scale, rotation, alpha, color, and sometimes effects. Direct code should make those values explicit in frame/action state; Swoof does not infer a tween or scene-transition policy.
- **Movie logic:** the bundle contains behavior such as input handling, state changes, clip creation/removal, and navigation. In direct code, express these as named actions/controllers and wire them to Swoof event or hit-test APIs.
- **Audio and other assets:** image and audio resources may be external files referenced by metadata, with playback controlled by code. In direct code, keep asset identifiers/loading separate from display-list construction and explicitly manage channels and resource cleanup.
- **Effects:** filters, masks, blend state, and color transforms add visual treatment to display objects. Use these as optional rendering properties and keep an eye on offscreen rasterization cost.

The generated `timeline-data.js` is playback data: its frames describe placements/removals, while character records describe vector draws, text/font data, bitmaps, buttons, filters, and nested sprite timelines. `bundle.js` carries compiled movie-specific behavior and calls the runtime's mount path. The sidecar may be plain or packed. Learn from the separation of artwork, timeline, logic, and assets; do not make those generated records your source authoring format.

The direct-authoring equivalent is to keep a movie document (scenes, symbols, instances, timeline tracks, assets, and actions) separate from the live display tree. Build or update `Sprite`, `Shape`, `TextField`, and other objects from that document, evaluate a frame, then call the renderer. This keeps editing/scrubbing deterministic and avoids coupling authoring data to transpiler internals.

## Runtime roles

Keep these responsibilities distinct when writing a new movie:

| Layer | Responsibility |
|---|---|
| Direct movie/document | Owns scenes, symbols, stable instance IDs, timeline tracks/keyframes, frame evaluation, actions, and app-level pause/seek/navigation. |
| `swooflib` | Supplies display objects, vector/text/bitmap drawing, transforms, events, hit testing, Flash-compatible classes, and low-level rendering/runtime pieces. |
| Browser host | Owns the canvas, animation scheduling, native input, asset fetch/decode, resizing, and cleanup. |
| Generated movie runtime | For transpiled output only: mounts the bundle and timeline data, runs compiled scripts, and applies SWF playback behavior. This is not required for a direct-authored movie. |

Use the transpiler/runtime path when the input is an existing SWF. For a movie created directly with Swoof, start from the direct-authoring example above and build the document/player layer your movie needs; do not route your new artwork through generated timeline records.

## Runtime initialization and integration boundary

`builtins.js` is the runtime assembly entry for generated movies. Importing it installs the Flash package tree, stage, and pointer binding, and publishes runtime helpers on `globalThis.__swoof_swflib`. `render.js`, `input.js`, and many `__swoof_swflib` members are implementation-level facilities used by the generated runtime.

For editor or standalone app development:

1. Keep the app's document/model separate from Flash display instances.
2. Build an adapter that maps app objects to `Shape`, `Sprite`, `TextField`, and other appropriate display objects.
3. Keep editing selection/handles separate from preview input dispatch.
4. Own app-level scheduling and timeline interpolation unless explicitly using a SWF-hosted `MovieClip`.
5. Avoid depending directly on private globals or low-level renderer/input helpers.
6. If multiple apps need the same mount/render/input lifecycle, add a small, tested public facade to `swooflib` and document that facade as the supported API.

The editor-specific adapter spike and acceptance checks are described in [`editorspec/swooflib-integration.md`](../editorspec/swooflib-integration.md).

## Source map

- `builtins.js` — assembles and installs the runtime builtins.
- `display.js` — display tree classes, geometry, transforms, and hit testing.
- `graphics.js` — `Graphics`, `Shape`, and `Sprite`.
- `geom.js`, `transform.js`, `matrix3d.js`, `projection.js` — points, rectangles, affine/color transforms, 3D matrices, and perspective projection.
- `text-field.js`, `text.js`, `text-paint.js` — text objects, formats, and painting.
- `events.js`, `input.js`, `pointer-bridge.js`, `stage.js` — events and input routing.
- `filters.js`, `render.js` — filter objects, masks, compositing, and Canvas display-tree rendering.
- `bitmap.js`, `bitmap-image.js` — `BitmapData`, `Bitmap`, and bitmap display-image handling.
- `sound.js` — sound loading/playback, channels, transforms, and mixer support.
- `loader.js` — `MovieClip`, `SimpleButton`, loader objects, and scene/frame metadata.
- `boot.js` — compiled movie timeline engine and movie mounting.
