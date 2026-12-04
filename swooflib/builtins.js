import { installMovieNetwork, allowMovieRequest, requestMovieNavigation, needsMovieAssetCors } from './movie-network.js';
import { registerAvm1BitmapSource } from './bitmap.js';
import { replaceLinkedBinaryData } from './bytearray.js';
import { openContextMenu } from './context-menu.js';
import { assignedDisplayMask, isDisplayMask, registerAuthoredMaskSource, registerAuthoredSpriteSizing, registerIndexedAuthoredChildren } from './display.js';
import { Event, EventDispatcher, beginFrameConstruction, createMovieTimers, dispatchDirectFrameEvent, dispatchOffstageFrameConstructed, enterFrameReceivers, frameConstructedToken, hasDirectFrameListener, hasFrameBroadcast, unregisterEnterFrameReceiver, weakFrameReceivers } from './events.js';
import { mapsPointerToMouse, normalizeFlashWheelDelta } from './filters.js';
import { hydrateTimelineGeometry } from './path-stream.js';
import { decodeAdpcmAudio } from './adpcm.js';
import { asPackages, builtins, installFlash, qualifiedAvm2BuiltinName } from './flash.js';
import { global } from './host.js';
import { activateTextLink, bindStagePointer, bitmapStencilHasPixel, cancelPrimaryClickSequence, canvasProgrammaticPointerAt, canvasWheelTextAt, hasStagePrimaryDispatch, pointerHitsLinkedChildArtwork, pointerMaskContains, pointerPassesDisplayMasks, primaryClickType, setCanvasAuthoredTarget, setCanvasAuthoredTouchPick, setCanvasHoveredButton, setCanvasTimelineOrder, timelineAuthoredAbove, topmostTextLinkAt } from './input.js';
import { bitmapDataFromImage, createMovieLoader, registerCompanionSwf, registerCompiledSwf, registerEmbeddedSwf } from './loader.js';
import { applyDisplayEffects, canCacheEffectRaster, effectRasterCache, paintOpaqueBackground, paintStageMask, rasterBounds, renderDisplayTree, renderTimelineStage } from './render.js';
import { createMovieSoundScope, createTimelineAudio, installSoundInstance, registerMixerSound, routeMixerMedia } from './sound.js';
import { allowStageMouseFocusChange, dispatchPendingStageRender, focusCanvasPointerTarget, installStage, setMovieClipButtonState, stageSingleton } from './stage.js';
import { Avm1LocalConnection, assignAvm2DefinitionLookup, qualifiedBuiltinNames } from './system.js';
import { applyCsmTextSettings, bindAvm1TextFieldFormat, bindAvm1TextFieldScroll, bindTextFieldSize, broadcastAvm1TextField, commitAvm1TextFieldScroll, createMovieTextField, htmlTextToPlainText } from './text-field.js';
import { authoredTextBounds, authoredTextFormatNumber, commitAvm1CanvasTextViewport, paintAuthoredText, scrollCanvasText, scrollCanvasTextHorizontal } from './text-paint.js';
import { createMovieFontLookup, createMovieTextBlock, flashDeviceFontAlias } from './text.js';

installStage();
installFlash(qualifiedBuiltinNames);
bindStagePointer();


// Flash timeline motion uses a global enterFrameBeacon EventDispatcher
export var enterFrameBeacon = new EventDispatcher();
try { global.enterFrameBeacon = enterFrameBeacon; } catch (_) {}

// Event sounds use the owning movie's character IDs and media elements.
// Embedded movies may have the same IDs as the root or each other.
export var rootTimelineAudio = createTimelineAudio(function () { return global.__swoof; });

global.__swoof_swflib = {
  version: 2,
  installMovieNetwork, allowMovieRequest, requestMovieNavigation, needsMovieAssetCors,
  hydrateTimelineGeometry: hydrateTimelineGeometry,
  decodeAdpcmAudio: decodeAdpcmAudio,
  qualifiedAvm2BuiltinName: qualifiedAvm2BuiltinName,
  bitmapDataFromImage: bitmapDataFromImage,
  registerAvm1BitmapSource: registerAvm1BitmapSource,
  builtins: builtins,
  packages: asPackages,
  setAvm2DefinitionLookup: assignAvm2DefinitionLookup,
  setLinkedBinaryData: replaceLinkedBinaryData,
  registerEmbeddedSwf: registerEmbeddedSwf,
  registerCompanionSwf: registerCompanionSwf,
  createMovieFontLookup: createMovieFontLookup,
  createMovieTextBlock: createMovieTextBlock,
  createMovieTextField: createMovieTextField,
  flashDeviceFontAlias: flashDeviceFontAlias,
  applyCsmTextSettings: applyCsmTextSettings,
  bindTextFieldSize: bindTextFieldSize,
  bindAvm1TextFieldScroll: bindAvm1TextFieldScroll,
  bindAvm1TextFieldFormat: bindAvm1TextFieldFormat,
  broadcastAvm1TextField: broadcastAvm1TextField,
  commitAvm1TextFieldScroll: commitAvm1TextFieldScroll,
  Avm1LocalConnection: Avm1LocalConnection,
  createMovieLoader: createMovieLoader,
  registerCompiledSwf: registerCompiledSwf,
  stage: stageSingleton,
  registerIndexedAuthoredChildren: registerIndexedAuthoredChildren,
  dispatchPendingStageRender: dispatchPendingStageRender,
  allowStageMouseFocusChange: allowStageMouseFocusChange,
  enterFrameBeacon: enterFrameBeacon,
  setCanvasAuthoredTarget: setCanvasAuthoredTarget,
  hasStagePrimaryDispatch: hasStagePrimaryDispatch,
  primaryClickType: primaryClickType,
  cancelPrimaryClickSequence: cancelPrimaryClickSequence,
  setCanvasAuthoredTouchPick: setCanvasAuthoredTouchPick,
  setCanvasTimelineOrder: setCanvasTimelineOrder,
  canvasProgrammaticPointerAt: canvasProgrammaticPointerAt,
  canvasWheelTextAt: canvasWheelTextAt,
  timelineAuthoredAbove: timelineAuthoredAbove,
  mapsPointerToMouse: mapsPointerToMouse,
  normalizeFlashWheelDelta: normalizeFlashWheelDelta,
  openContextMenu: openContextMenu,
  pointerPassesDisplayMasks: pointerPassesDisplayMasks,
  pointerHitsLinkedChildArtwork: pointerHitsLinkedChildArtwork,
  pointerMaskContains: pointerMaskContains,
  isDisplayMask: isDisplayMask,
  assignedDisplayMask: assignedDisplayMask,
  registerAuthoredMaskSource: registerAuthoredMaskSource,
  registerAuthoredSpriteSizing: registerAuthoredSpriteSizing,
  paintStageMask: paintStageMask,
  bitmapStencilHasPixel: bitmapStencilHasPixel,
  setCanvasHoveredButton: setCanvasHoveredButton,
  focusCanvasPointerTarget: focusCanvasPointerTarget,
  setMovieClipButtonState: setMovieClipButtonState,
  renderDisplayTree: renderDisplayTree,
  renderTimelineStage: renderTimelineStage,
  authoredTextBounds: authoredTextBounds,
  authoredTextFormatNumber: authoredTextFormatNumber,
  paintAuthoredText: paintAuthoredText,
  commitAvm1CanvasTextViewport: commitAvm1CanvasTextViewport,
  scrollCanvasText: scrollCanvasText,
  scrollCanvasTextHorizontal: scrollCanvasTextHorizontal,
  htmlTextToPlainText: htmlTextToPlainText,
  applyDisplayEffects: applyDisplayEffects,
  rasterBounds: rasterBounds,
  paintOpaqueBackground: paintOpaqueBackground,
  canCacheEffectRaster: canCacheEffectRaster,
  effectRasterCache: effectRasterCache,
  topmostTextLinkAt: topmostTextLinkAt,
  activateTextLink: activateTextLink,
  dispatchOffstageFrameConstructed: dispatchOffstageFrameConstructed,
  beginFrameConstruction: beginFrameConstruction,
  /** Dispatch frame pulse for Animator* / enterFrameBeacon / stage listeners. */
  pulseFrameEvents: function () {
    var registered = Array.from(enterFrameReceivers);
    var notified = new Set();
    var visited = new Set();
    function enterFrame(node) {
      if (notified.has(node)) return;
      notified.add(node);
      dispatchDirectFrameEvent(node, Event.ENTER_FRAME);
    }
    function frameBookends(node) {
      if (hasDirectFrameListener(node, Event.FRAME_CONSTRUCTED) && node._swoofConstructedToken !== frameConstructedToken) {
        dispatchDirectFrameEvent(node, Event.FRAME_CONSTRUCTED);
      }
      if (hasDirectFrameListener(node, Event.EXIT_FRAME)) dispatchDirectFrameEvent(node, Event.EXIT_FRAME);
    }
    function pulse(node) {
      if (!node || typeof node.dispatchEvent !== 'function' || visited.has(node)) return;
      visited.add(node);
      if (hasDirectFrameListener(node, Event.ENTER_FRAME)) enterFrame(node);
      frameBookends(node);
      var kids = node._children;
      if (kids) {
        for (var i = 0; i < kids.length; i++) pulse(kids[i]);
      }
    }
    try {
      enterFrameBeacon.dispatchEvent(new Event(Event.ENTER_FRAME));
      enterFrameBeacon.dispatchEvent(new Event(Event.FRAME_CONSTRUCTED));
      enterFrameBeacon.dispatchEvent(new Event(Event.EXIT_FRAME));
    } catch (_) {}
    try { pulse(stageSingleton); } catch (_) {}
    // Flash broadcasts frameConstructed and exitFrame to every listening
    // display object, including ones that are not on the stage.
    for (var receiver of registered) {
      if (!enterFrameReceivers.has(receiver)) continue;
      var target = weakFrameReceivers ? receiver.deref() : receiver;
      if (!target) enterFrameReceivers.delete(receiver);
      else if (!hasFrameBroadcast(target)) unregisterEnterFrameReceiver(target);
      else if (!visited.has(target)) {
        if (hasDirectFrameListener(target, Event.ENTER_FRAME)) enterFrame(target);
        frameBookends(target);
      }
    }
  },
  createTimelineAudio: createTimelineAudio,
  createMovieSoundScope: createMovieSoundScope,
  installSoundInstance: installSoundInstance,
  createMovieTimers: createMovieTimers,
  registerMixerSound: registerMixerSound,
  routeMixerMedia: routeMixerMedia,
  playSound: rootTimelineAudio.playSound,
  stopSound: rootTimelineAudio.stopSound,
};
