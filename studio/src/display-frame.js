// Construct one frame of the authored display tree. Canvas strips on either
// side of native inputs recreate only the active chain of Sprite containers.
import { maskSources } from './masks.js';
import { vectorMaskPath } from './vector-geometry.js';
import { Sprite } from '../swooflib/graphics.js';
import { ColorTransform, Matrix } from '../swooflib/geom.js';
import { renderDisplayTree } from '../swooflib/render.js';
import { matrixComponents, orderedSceneElements, pointToLocal, poseAt } from './model.js';
import { advanceSymbol, scopedId, symbolFrame, symbolPlacementFrame } from './symbols.js';

function displayMatrix(pose) {
  const { a, b, c, d } = matrixComponents(pose);
  return new Matrix(a, b, c, d, pose.x, pose.y);
}

function insideBounds(pose, point) {
  const local = pointToLocal(point, pose);
  return Math.abs(local.x) <= pose.width / 2 && Math.abs(local.y) <= pose.height / 2;
}

export function buildDisplayFrame({ scene, symbols, playhead, ctx, preview, makeArtwork, makeButton,
  inPreview, previewHiddenIds, clocks, editingTextElementId, pressedButtonId, hoveredButtonId, selectedId }) {
  const definitions = new Map(symbols.map(item => [item.id, item]));
  const entries = new Map();
  const controls = [];
  const timelines = [];
  let root = new Sprite();
  let paint = ctx;
  let lastInput = null;
  let paintClips = [];

  // Keep adjacent display objects in one Swoof tree until their clipping region
  // changes or a native input splits the canvas. Paths are in stage coordinates.
  function flush() {
    if (root.numChildren) {
      paint.save();
      for (const clip of paintClips) paint.clip(clip.stagePath);
      renderDisplayTree(paint, root, 0);
      paint.restore();
    }
    root = new Sprite();
  }

  // Tints and brightness (pose.colorTransform); `alpha` stays the pose's opacity.
  function applyColor(display, colorTransform, alpha) {
    if (colorTransform) {
      const c = colorTransform;
      display.transform.colorTransform = new ColorTransform(c.redMultiplier, c.greenMultiplier, c.blueMultiplier, 1,
        c.redOffset, c.greenOffset, c.blueOffset, 0);
    }
    display.alpha = alpha;
  }

  function container(parent, name, matrix, opacity = 1, colorTransform = null) {
    let strip, sprite;
    return () => {
      if (strip !== root) {
        strip = root;
        sprite = new Sprite();
        sprite.name = name;
        if (matrix) sprite.transform.matrix = matrix;
        applyColor(sprite, colorTransform, opacity);
        parent().addChild(sprite);
      }
      return sprite;
    };
  }

  function drawTimeline(timeline, frame, scope, parent, world, opacity, parentFrame, inheritedClips, exposure = '', repeatOnTick = false, audioActive = true) {
    if (inPreview) timelines.push({ timeline, frame, scope, parentFrame, exposure, repeatOnTick, audioActive });
    const childrenInTimeline = [];
    let groupId, mount = parent;
    const visible = orderedSceneElements(timeline, { includeHidden: false, frame })
      .filter(item => !inPreview || !previewHiddenIds.has(scopedId(scope, item.id)));
    const sources = maskSources(timeline);
    const stencils = new Map();
    for (const element of visible) {
      if (!sources.has(element.id)) continue;
      const pose = poseAt(element, frame);
      const global = displayMatrix(pose).concat(world);
      stencils.set(element.id, { element, path: vectorMaskPath(element, pose, global) });
    }
    const chains = new Map();
    function clipsFor(maskId) {
      if (!maskId) return inheritedClips;
      if (chains.has(maskId)) return chains.get(maskId);
      const clips = [...inheritedClips];
      let id = maskId;
      while (id && stencils.has(id)) {
        const stencil = stencils.get(id);
        clips.push(stencil.path);
        id = stencil.element.maskId;
      }
      // A hidden or blank source anywhere in the chain hides the entire target.
      const result = id ? null : clips;
      chains.set(maskId, result);
      return result;
    }
    for (const element of visible) {
      const id = scopedId(scope, element.id);
      const stencil = stencils.get(element.id);
      if (stencil) {
        if (!inPreview && !scope.length && selectedId === element.id) {
          const path = stencil.path.stagePath;
          entries.set(id, { pose: poseAt(element, frame), maskPath: path,
            hit: point => ctx.isPointInPath(path, point.x, point.y) });
        }
        continue;
      }
      const clips = clipsFor(element.maskId);
      if (!clips) continue;
      if (element.groupId !== groupId) {
        groupId = element.groupId;
        mount = groupId ? container(parent, groupId) : parent;
      }
      const pose = poseAt(element, frame);
      const matrix = displayMatrix(pose);
      const global = matrix.clone().concat(world);
      const globalPose = { ...pose, matrix: global, x: global.tx, y: global.ty, opacity: opacity * pose.opacity };
      const entry = { id, element, timeline, frame, parentFrame, scope, pose: globalPose, clips };
      entries.set(id, entry);
      if (element.type === 'symbol') {
        const definition = definitions.get(element.symbolId);
        const childScope = [...scope, element.id];
        let clock = inPreview && clocks.get(id);
        if (clock && (frame < clock.lastFrame ||
            element.keyframes.some(key => key.blank && key.frame > clock.lastFrame && key.frame <= frame))) {
          clocks.delete(id);
          clock = null;
        }
        if (clock) clock.lastFrame = frame;
        const placement = symbolPlacementFrame(element, frame);
        const childFrame = clock
          ? advanceSymbol(element, definition, clock.frame, clock.play ? frame - clock.anchor : 0)
          : symbolFrame(element, definition, frame, placement);
        // Map the definition artboard onto the instance's authored rectangle.
        const local = new Matrix(pose.width / definition.width, 0, 0, pose.height / definition.height,
          -pose.width / 2, -pose.height / 2).concat(matrix);
        const childMount = container(mount, element.name, local, pose.opacity, pose.colorTransform);
        const loops = element.symbolMode ? element.symbolMode === 'loop' : definition.loop;
        const first = element.firstFrame ?? definition.startFrame;
        const running = element.symbolMode !== 'single' && clock?.play !== false;
        const elapsedFrame = clock ? clock.frame + frame - clock.anchor : first + frame - placement;
        const children = drawTimeline(definition, childFrame, childScope, childMount,
          local.clone().concat(world), globalPose.opacity, frame, clips, `${exposure}/${placement}`,
          running && loops && first === definition.durationFrames,
          audioActive && running && (loops || elapsedFrame <= definition.durationFrames));
        entry.hit = children.length
          ? point => children.some(child => child.hit(point))
          : point => !inPreview && insideBounds(globalPose, point);
      } else if (inPreview && element.inputText) {
        flush();
        preview.input({ id, name: element.name }, globalPose, clips);
        lastInput = id;
        entry.hit = point => insideBounds(globalPose, point);
      } else {
        if (lastInput !== null) {
          paint = preview.canvasAbove(lastInput);
          lastInput = null;
        }
        if (paintClips !== clips) {
          flush();
          paintClips = clips;
        }
        const art = makeArtwork(element, pose);
        const display = element.buttonAction
          ? makeButton(art, element, pose, inPreview && pressedButtonId === id, inPreview && hoveredButtonId === id)
          : art;
        display.name = element.name;
        display.transform.matrix = matrix;
        applyColor(display, pose.colorTransform, !scope.length && editingTextElementId === element.id ? 0 : pose.opacity);
        mount().addChild(display);
        entry.hit = point => display.hitTestPoint(point.x, point.y, true);
      }
      if (clips.length) {
        const hit = entry.hit;
        entry.hit = point => clips.every(clip => ctx.isPointInPath(clip.stagePath, point.x, point.y)) && hit(point);
      }
      if (inPreview && element.buttonAction) preview.button(entry);
      if (element.buttonAction || element.inputText) controls.push(entry);
      childrenInTimeline.push(entry);
    }
    return childrenInTimeline;
  }

  drawTimeline(scene, playhead, [], () => root, new Matrix(), 1, playhead, []);
  for (const id of clocks.keys()) {
    if (!entries.has(id)) clocks.delete(id);
  }
  flush();
  return { entries, controls, paint, timelines };
}
