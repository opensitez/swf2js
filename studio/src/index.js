import { controlDefinitions, CONTROL_KINDS, defaultControlParameters } from '../../swooflib/control-definitions.js';
import { readControl } from './authored-controls.js';
import { bindPreviewInteractions } from './preview-interactions.js';
import { bindingKeys, isKeyTrigger } from './interaction-triggers.js';
import { createSceneTransition, createTransitionInspector } from './scene-transition.js';
import { setPoseAtFrame, setNumericPoseAtFrame, setStageNumber, setStartFrame, removeObjects, removeProjectScene } from './document-editing.js';
import { createMediaLibrary } from './media-library.js';
import { createProjectSession } from './project-session.js';
import { hasScripts } from './scripts.js';
import { createProjectsUi } from './projects-dialog.js';
import { createPreviewAudio } from './preview-audio.js';
import { decodeAsset } from './media-assets.js';
import { createEventEditor } from './event-editor.js';
import { applyScriptDrafts, createScriptEditor, editAttachedScript } from './script-editor.js';
import { scriptReferenceWarnings } from './script-references.js';
import { editorFieldFont, fieldText, isEditableText, materializeHtmlText, syncEmbeddedFonts } from './text-fields.js';
import { createHandlerEditor } from './handler-editor.js';
import { createEventDispatcher, objectAction } from './frame-events.js';
import { maskCandidates } from './masks.js';
import { createAppearanceInspector } from './appearance-inspector.js';
import { paintHints, anchor, isVector, eraseArtwork, fillEnclosedArea, gradientDrag, paintStroke } from './paint-tools.js';
import { hasVectorFill, readAppearance, shapePropertyValue } from './vector-style.js';
import { groupMembers, groupElements, ungroupElements, reorderElements, groupTransformSources, transformMembers } from './groups.js';
import { createSymbolLibrary } from './symbol-library.js';
import { scopedId } from './symbols.js';
import { renderObjects } from './object-list.js';
import {
  createCanvasRenderer,
  rotationHandleWorld,
  stageUnitsPerCssPixel,
  transformHandles,
} from './canvas.js';
import { layerIcon } from './layer-icons.js';
import { createTimeline } from './timeline.js';
import { createHistory } from './history.js';
import { startBusy } from './busy.js';
import { createComponentInspector } from './component-inspector.js';
import { startTrack, editTrack, keyLayer, resizeScene, editSceneFrame } from './frame-editing.js';
import { advancePlayhead } from './playback.js';
import {
  projectDocument,
  serializeProject,
  parseProjectJson,
  nextIdSequenceForProject,
  validateButtonAction,
} from './project-io.js';
import {
  poseAt,
  ensureKeyframe,
  visibleAt,
  matrixComponents,
  pointToLocal,
  pointToWorld,
  orderedSceneLayers,
  orderedSceneElements,
  selectionBounds,
  findElementLayer,
  isElementLocked,
  addLayerToScene,
  renameSceneLayer,
  reorderSceneLayer,
  removeSceneLayer,
  moveElementToLayer,
} from './model.js';

const controlMenu = document.querySelector('.control-tools-menu');
for (const kind of CONTROL_KINDS) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.tool = kind;
  button.textContent = controlDefinitions[kind].label;
  controlMenu.append(button);
}
const paintOptions = document.querySelector('#paint-options');
const paintColor = document.querySelector('#paint-color');
const paintSize = document.querySelector('#paint-size');
let sampledGradient = null;
paintColor.addEventListener('input', () => { sampledGradient = null; });

const history = createHistory();
const DEFAULT_DURATION = 120;
const project = {
  stage: {
    width: 800,
    height: 450,
    frameRate: 24,
    background: '#101820',
  },
  scenes: [],
  symbols: [],
  assets: [],
};

let idSequence = 0;
let selectedSceneId = null;
let selectedLayerId = null;
let returnViews = [];
let preferredSymbol;
const symbolClocks = new Map();
const eventDispatcher = createEventDispatcher();
let previewOrigin;
let selectedElementIds = [];
let pendingLayerDeleteId = null;
let editingLayerId = null;
let playhead = 1;
let playing = false;
let previewMode = false;
let hoveredButtonId = null;
let pressedButtonId = null;
const previewHiddenIds = new Set();
let lastTick = null;
let timeAccumulator = 0;
let animationRequest = 0;
let dragState = null;
let pendingPath = null;
let activeTool = 'select';
let editingTextElementId = null;
let originalTextDuringEdit = null;
let statusTimeout = 0;
let sampleRequest;

const elements = {
  undo: document.querySelector('#undo'),
  redo: document.querySelector('#redo'),
  canvas: document.querySelector('#stage'),
  stageMat: document.querySelector('.stage-mat'),
  sceneList: document.querySelector('#scene-list'),
  layerList: document.querySelector('#layer-list'),
  addLayer: document.querySelector('#add-layer'),
  layerDeletePrompt: document.querySelector('#layer-delete-prompt'),
  layerDeleteMessage: document.querySelector('#layer-delete-message'),
  layerDeleteTarget: document.querySelector('#layer-delete-target'),
  layerDeleteMove: document.querySelector('#layer-delete-move'),
  layerDeleteAll: document.querySelector('#layer-delete-all'),
  layerDeleteCancel: document.querySelector('#layer-delete-cancel'),
  groupObjects: document.querySelector('#group-objects'),
  ungroupObjects: document.querySelector('#ungroup-objects'),
  raiseObjects: document.querySelector('#raise-objects'),
  lowerObjects: document.querySelector('#lower-objects'),
  objectHint: document.querySelector('#object-selection-hint'),
  elementList: document.querySelector('#element-list'),
  elementCount: document.querySelector('#element-count'),
  emptyElements: document.querySelector('#empty-elements'),
  emptyStage: document.querySelector('#empty-stage'),
  sceneName: document.querySelector('#scene-name'),
  sceneDuration: document.querySelector('#scene-duration'),
  sceneLoop: document.querySelector('#scene-loop'),
  inputText: document.querySelector('#input-text'),
  sceneStartFrame: document.querySelector('#scene-start-frame'),
  stageWidth: document.querySelector('#stage-width'),
  stageHeight: document.querySelector('#stage-height'),
  stageFps: document.querySelector('#stage-fps'),
  stageBackground: document.querySelector('#stage-background'),
  stageSizeLabel: document.querySelector('#stage-size-label'),
  stageFpsLabel: document.querySelector('#stage-fps-label'),
  stageSceneName: document.querySelector('#stage-scene-name'),
  playhead: document.querySelector('#playhead'),
  frameReadout: document.querySelector('#frame-readout'),
  timelineRuler: document.querySelector('#timeline-ruler'),
  timelineLanes: document.querySelector('#timeline-lanes'),
  frameEdit: document.querySelector('#frame-edit'),
  addKeyframe: document.querySelector('#add-keyframe'),
  tweenEasing: document.querySelector('#tween-easing'),
  closePath: document.querySelector('#close-path'),
  finishPath: document.querySelector('#finish-path'),
  editText: document.querySelector('#edit-text'),
  textEditLayer: document.querySelector('#text-edit-layer'),
  textEditInput: document.querySelector('#text-edit-input'),
  textEditDone: document.querySelector('#text-edit-done'),
  textEditCancel: document.querySelector('#text-edit-cancel'),
  vectorStyleFields: document.querySelector('#vector-style-fields'),
  textContentLabel: document.querySelector('#text-content-label'),
  textStyleFields: document.querySelector('#text-style-fields'),
  playButton: document.querySelector('#play-button'),
  previewButton: document.querySelector('#preview-button'),
  stopButton: document.querySelector('#stop-button'),
  deleteElement: document.querySelector('#delete-element'),
  deleteScene: document.querySelector('#delete-scene'),
  previousFrame: document.querySelector('#previous-frame'),
  nextFrame: document.querySelector('#next-frame'),
  instanceSettings: document.querySelector('#instance-settings'),
  instanceMode: document.querySelector('#instance-mode'),
  instanceFirst: document.querySelector('#instance-first'),
  elementForm: document.querySelector('#element-form'),
  noSelection: document.querySelector('#no-selection'),
  elementType: document.querySelector('#element-type'),
  elementLayer: document.querySelector('#element-layer'),
  maskSource: document.querySelector('#mask-source'),
  maskUsage: document.querySelector('#mask-usage'),
  elementLockedWarning: document.querySelector('#element-locked-warning'),
  toolButtons: [...document.querySelectorAll('[data-tool]')],
  previewBadge: document.querySelector('#preview-badge'),
  status: document.querySelector('#status-message'),
  importProject: document.querySelector('#import-project'),
  exportProject: document.querySelector('#export-project'),
  projectIoDialog: document.querySelector('#project-io-dialog'),
  projectIoForm: document.querySelector('#project-io-form'),
  projectIoTitle: document.querySelector('#project-io-title'),
  projectIoDescription: document.querySelector('#project-io-description'),
  projectIoTextarea: document.querySelector('#project-io-textarea'),
  projectIoError: document.querySelector('#project-io-error'),
  projectIoClose: document.querySelector('#project-io-close'),
  projectIoCancel: document.querySelector('#project-io-cancel'),
  projectIoCopy: document.querySelector('#project-io-copy'),
  projectIoSubmit: document.querySelector('#project-io-submit'),
  projectIoExamples: document.querySelector('#project-io-examples'),
  elementIsButton: document.querySelector('#element-is-button'),
  buttonTrigger: document.querySelector('#button-trigger'),
  buttonKey: document.querySelector('#button-key'),
  buttonSwipe: document.querySelector('#button-swipe'),
  buttonActionFields: document.querySelector('#button-action-fields'),
  buttonActionType: document.querySelector('#button-action-type'),
  buttonTargetSceneWrap: document.querySelector('#button-target-scene-wrap'),
  jumpPlay: document.querySelector('#jump-play'),
  inputOperation: document.querySelector('#input-operation'),
  insertValue: document.querySelector('#insert-value'),
  buttonTargetScene: document.querySelector('#button-target-scene'),
  buttonTargetFrameWrap: document.querySelector('#button-target-frame-wrap'),
  buttonTargetFrame: document.querySelector('#button-target-frame'),
  buttonTargetElementWrap: document.querySelector('#button-target-element-wrap'),
  buttonTargetElement: document.querySelector('#button-target-element'),
  buttonActionWarning: document.querySelector('#button-action-warning'),
};

const canvasRenderer = createCanvasRenderer(elements.canvas, document.querySelector('#preview-surface'));
elements.buttonKey.replaceChildren(...bindingKeys.map(key => new Option(key.replace('Arrow', 'Arrow '), key)));
const previewInteractions = bindPreviewInteractions({
  mat: elements.stageMat, canvas: elements.canvas, renderer: canvasRenderer,
  active: () => isInteractivePreview() && !sceneTransition.active,
  point: pointerToStage, run: runButtonAction,
  feedback(hover, press) {
    if (hover === hoveredButtonId && press === pressedButtonId) return;
    hoveredButtonId = hover;
    pressedButtonId = press;
    renderCanvas();
  },
});

const sceneTransition = createSceneTransition(elements.canvas, document.querySelector('#preview-surface'), () => {
  renderAll();
  dispatchFrameEvents();
});
const transitionInspector = createTransitionInspector({
  current: () => project.scenes.find(scene => scene.id === selectedSceneId),
  locked: isInteractivePreview, commit: renderAll, report: showStatus,
});

function isInteractivePreview() {
  return previewMode || playing;
}

function hasProjectId(id) {
  return project.assets.some(asset => asset.id === id) || project.scripts?.some(script => script.id === id) || [...project.scenes, ...project.symbols].some(
    scene =>
      scene.id === id || scene.audioClips?.some(clip => clip.id === id) ||
      scene.layers?.some(layer => layer.id === id) ||
      scene.elements.some(element => element.id === id || element.groupId === id),
  );
}

function makeId(prefix) {
  let candidate;
  do {
    idSequence += 1;
    candidate = `${prefix}-${idSequence}`;
  } while (hasProjectId(candidate));
  return candidate;
}

function makeScene(name, kind = 'scene') {
  return {
    id: makeId(kind),
    name,
    durationFrames: DEFAULT_DURATION,
    startFrame: 1,
    loop: false,
    layers: [{ id: makeId('layer'), name: 'Layer 1', visible: true, locked: false, order: 0 }],
    elements: [],
  };
}

function activeScene() {
  return project.scenes.find(scene => scene.id === selectedSceneId) ??
    project.symbols.find(symbol => symbol.id === selectedSceneId) ?? null;
}

function workingStage() {
  const timeline = activeScene();
  return timeline?.width ? { ...project.stage, width: timeline.width, height: timeline.height } : project.stage;
}

function authoringView() {
  return { selectedSceneId, selectedLayerId, selectedElementIds: [...selectedElementIds], playhead };
}

function restoreView(view) {
  ({ selectedSceneId, selectedLayerId, playhead } = view);
  selectedElementIds = [...view.selectedElementIds];
}

function enterSymbol(id) {
  if (!project.symbols.some(symbol => symbol.id === id) || id === selectedSceneId) return;
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  returnViews.push(authoringView());
  preferredSymbol = id;
  selectScene(id);
}

const renderSymbolLibrary = createSymbolLibrary({
  create() {
    if (editingTextElementId) closeTextEditor(true);
    if (pendingPath) cancelPendingPath();
    const symbol = makeScene(`Symbol ${project.symbols.length + 1}`, 'symbol');
    Object.assign(symbol, { width: 320, height: 200, durationFrames: 24, loop: true });
    project.symbols.push(symbol);
    enterSymbol(symbol.id);
    elements.sceneName.focus();
    elements.sceneName.select();
  },
  edit: enterSymbol,
  scripts(id) {
    const symbol = project.symbols.find(item => item.id === id);
    if (symbol) openHandlers(symbol, symbol.button ? 'button' : 'symbol');
  },
  place(id) {
    const symbol = project.symbols.find(item => item.id === id);
    if (!symbol) return;
    if (editingTextElementId) closeTextEditor(true);
    if (pendingPath) cancelPendingPath();
    createShape('symbol', { width: symbol.width, height: symbol.height, symbol });
  },
  back() {
    if (editingTextElementId) closeTextEditor(true);
    if (pendingPath) cancelPendingPath();
    preferredSymbol = selectedSceneId;
    restoreView(returnViews.pop());
    pendingLayerDeleteId = editingLayerId = null;
    renderAll();
  },
});

function activeLayer() {
  const scene = activeScene();
  if (!scene) return null;
  return scene.layers.find(layer => layer.id === selectedLayerId) ?? orderedSceneLayers(scene).at(-1) ?? null;
}

function selectedElement() {
  const scene = activeScene();
  return selectedElementIds.length === 1 ? scene?.elements.find(element => element.id === selectedElementIds[0]) : null;
}

function formatNumber(value) {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

function updatePoseProperty(element, property, value) {
  if (property === 'text') materializeHtmlText(element);
  setPoseAtFrame(element, playhead, property, value);
}

function showStatus(message, isError = false) {
  window.clearTimeout(statusTimeout);
  document.querySelector('#preview-error-script').hidden = true;
  elements.status.textContent = message;
  elements.status.title = message;
  const status = document.getElementById('status-announcement');
  const alert = document.getElementById('error-announcement');
  (isError ? status : alert).replaceChildren();
  (isError ? alert : status).replaceChildren(document.createTextNode(message));
  elements.status.classList.toggle('is-error', isError);
  elements.status.classList.add('is-visible');
  statusTimeout = window.setTimeout(() => {
    elements.status.classList.remove('is-visible');
  }, 2200);
}

const scriptEditorContext = { project, commit: () => renderAll(), editScript: createScriptEditor({ project }), makeId };
const openEventEditor = createEventEditor(scriptEditorContext);
const openHandlers = createHandlerEditor(scriptEditorContext);

function movieBuildError(response, body) {
  const error = new Error(body.error?.message ?? body.message ?? `The server answered ${response.status}`);
  if (body.error?.code === 'script_error') error.diagnostic = body.error;
  return error;
}

function showScriptErrorLink(selector, diagnostic) {
  const index = project.scripts?.findIndex(script => script.id === diagnostic?.script);
  if (index == null || index < 0) return;
  const script = project.scripts[index];
  const button = document.querySelector(selector);
  button.hidden = false;
  button.onclick = async () => {
    if (project.scripts?.[index] !== script) { button.hidden = true; return; }
    if (elements.projectIoDialog.open) elements.projectIoDialog.close();
    const edit = await scriptEditorContext.editScript(script, script.name || script.id, diagnostic);
    if (edit && project.scripts[index] === script) {
      project.scripts[index] = { ...script, code: edit.code };
      renderAll();
      showStatus('Script updated');
      button.hidden = true;
    }
  };
}

const previewAudio = createPreviewAudio(message => showStatus(message, true));
const projectSession = createProjectSession({
  getDocument: () => JSON.parse(serializeProject(project, 0)),
  liveAssets: () => project.assets,
  report: showStatus,
  onState({ name, dirty, saving, served, journalFailed }) {
    const save = document.getElementById('save-project');
    save.dataset.dirty = String(dirty);
    save.dataset.failed = String(journalFailed);
    save.disabled = saving;
    const state = `${served ? name : 'Untitled project'}${dirty ? ', unsaved changes' : served ? ', saved' : ''}`;
    document.getElementById('project-state').textContent = state;
    document.title = `${dirty ? '• ' : ''}${served ? name + ' — ' : ''}Swoof Studio`;
  },
});
const mediaLibrary = createMediaLibrary({ project, makeId, report: showStatus, commit: () => renderAll(),
  upload: (file, onProgress) => projectSession.upload(file, onProgress),
  dropTargets: [
    { element: document.getElementById('library-panel') },
    { element: document.getElementById('stage'), onDrop(assets, event) {
      const rect = elements.canvas.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      const point = inside ? pointerToStage(event) : undefined;
      for (const asset of assets) mediaLibrary.place(asset, point);
    } },
  ],
  state: () => ({ timeline: activeScene(), frame: playhead, locked: isInteractivePreview(),
    layerLocked: activeLayer()?.locked || activeLayer()?.visible === false }),
  placeBitmap(asset, image, point) {
    const stage = workingStage();
    const scale = Math.min(1, stage.width / image.naturalWidth, stage.height / image.naturalHeight);
    createShape('bitmap', { asset, width: Math.max(1, image.naturalWidth * scale), height: Math.max(1, image.naturalHeight * scale), ...point });
  },
});

function previewNavigation(target) {
  previewInteractions.reset();
  if (target.transition && target.id !== selectedSceneId) {
    renderCanvas();
    sceneTransition.begin(target.transition, project.stage.frameRate);
    lastTick = null;
    timeAccumulator = 0;
  }
  previewAudio.reset();
  previewHiddenIds.clear();
  symbolClocks.clear();
  eventDispatcher.reset();
  hoveredButtonId = pressedButtonId = null;
  returnViews = [];
  selectedSceneId = target.id;
  selectedLayerId = orderedSceneLayers(target).at(-1)?.id ?? null;
  selectedElementIds = [];
  playhead = target.startFrame ?? 1;
}

function rememberPreviewOrigin() {
  previewAudio.unlock(project.assets);
  if (!previewOrigin) {
    previewOrigin = { ...authoringView(), returnViews: [...returnViews] };
    elements.canvas.focus({ preventScroll: true });
  }
}

function updateClock(ctx, frame, play) {
  const id = scopedId(ctx.scope.slice(0, -1), ctx.scope.at(-1));
  symbolClocks.set(id, { anchor: ctx.parentFrame, lastFrame: ctx.parentFrame, frame, play });
}

function executeFrameAction(action, ctx) {
  // Scripts run only on the swf2js player (studiospec/actionscript.md).
  if (action.type === 'script') return;
  if (objectAction(action.type)) {
    const id = scopedId(ctx.scope, action.target);
    if (action.type === 'hide' || (action.type === 'toggleVisibility' && !previewHiddenIds.has(id))) previewHiddenIds.add(id);
    else previewHiddenIds.delete(id);
    return;
  }
  if (action.type === 'gotoScene') {
    previewNavigation(project.scenes.find(scene => scene.id === action.target));
    playing = Boolean(action.play);
    return;
  }
  const jump = action.type === 'gotoFrame';
  const play = action.type === 'play' || (jump && Boolean(action.play));
  if (jump) eventDispatcher.reenter(ctx.scope);
  if (jump) previewAudio.reset(ctx.scope);
  if (ctx.scope.length) updateClock(ctx, jump ? action.target : ctx.frame, play);
  else {
    if (jump) playhead = action.target;
    playing = play;
  }
}

function schedulePlayback() {
  if (playing && !sceneTransition.active && !animationRequest) animationRequest = requestAnimationFrame(playbackTick);
  if (!playing || sceneTransition.active) {
    if (animationRequest) cancelAnimationFrame(animationRequest);
    animationRequest = 0;
    lastTick = null;
    timeAccumulator = 0;
  }
}

function dispatchFrameEvents(tick = false) {
  if (tick) eventDispatcher.tick(canvasRenderer.previewTimelines());
  try {
    if (eventDispatcher.settle(() => sceneTransition.active ? [] : canvasRenderer.previewTimelines(), executeFrameAction, renderCanvas)) renderAll();
  } catch (error) {
    playing = false;
    renderAll();
    showStatus(error.message, true);
  }
  schedulePlayback();
}

function setFrame(frame) {
  const scene = activeScene();
  if (!scene) return;
  if (editingTextElementId) closeTextEditor(true);
  playhead = Math.max(1, Math.min(scene.durationFrames, Math.round(frame)));
  renderAll();
  if (isInteractivePreview()) dispatchFrameEvents();
}

function clearPreviewState() {
  previewInteractions.reset();
  sceneTransition.cancel();
  if (previewOrigin) {
    const at = selectedSceneId === previewOrigin.selectedSceneId ? playhead : previewOrigin.playhead;
    restoreView(previewOrigin);
    returnViews = previewOrigin.returnViews;
    playhead = at;
  }
  previewOrigin = null;
  eventDispatcher.reset();
  previewMode = false;
  hoveredButtonId = null;
  pressedButtonId = null;
  previewHiddenIds.clear();
  symbolClocks.clear();
  hideSwfPlayer();
}

// Projects whose behavior is ActionScript play on the swf2js runtime (studiospec/actionscript.md
// §3). The server builds a movie from the project as it is now, unsaved edits included.
let swfPlayer = null;
let previewRequest = 0;
let previewKeepAlive;
function usesSwfPlayer() {
  return hasScripts(project) || [...project.scenes, ...(project.symbols ?? [])].some(timeline =>
    timeline.scalingGrid || timeline.trackAsMenu || timeline.buttonSounds || timeline.audioClips?.some(clip => clip.soundInfo));
}
async function showSwfPlayer() {
  const request = ++previewRequest;
  rememberPreviewOrigin();
  previewMode = true;
  renderAll();
  showStatus('Building the preview…');
  const stopBusy = startBusy('Building the preview…');
  let url, notes = [];
  try {
    const response = await fetch('/api/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: projectDocument(project), projectId: projectSession.served ? projectSession.id : null,
        externalResources: document.querySelector('#preview-network').value }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw movieBuildError(response, body);
    url = body.url;
    notes = Array.isArray(body.notes) ? body.notes.filter(note => typeof note === 'string') : [];
  } catch (error) {
    stopBusy();
    if (request !== previewRequest) return false;
    clearPreviewState();
    renderAll();
    showStatus(`Preview could not be built: ${error.message}`, true);
    showScriptErrorLink('#preview-error-script', error.diagnostic);
    return false;
  }
  if (request !== previewRequest || !previewMode) {
    stopBusy();
    return false;
  }
  if (!swfPlayer) {
    swfPlayer = document.createElement('iframe');
    swfPlayer.id = 'swf-player';
    swfPlayer.className = 'swf-player';
    swfPlayer.title = 'Movie preview with ActionScript';
    swfPlayer.setAttribute('allow', 'autoplay');
    swfPlayer.addEventListener('load', () => {
      if (!swfPlayer.hidden) swfPlayer.contentWindow?.focus();
    });
    document.querySelector('.stage-workarea').append(swfPlayer);
  }
  swfPlayer.hidden = false;
  // Keep the indicator up while the player loads the movie data, with a fallback.
  swfPlayer.addEventListener('load', stopBusy, { once: true });
  setTimeout(stopBusy, 20000);
  swfPlayer.src = url;
  clearInterval(previewKeepAlive);
  previewKeepAlive = setInterval(() => fetch(url, { method: 'HEAD' }).catch(() => {}), 5 * 60 * 1000);
  // Parts of the project that do not run in this preview (swipes, nested masks, …).
  showStatus(notes.length ? `Previewing with ActionScript. Not in this preview: ${notes.join('; ')}.` : 'Previewing with ActionScript.');
  return true;
}
function hideSwfPlayer() {
  clearInterval(previewKeepAlive);
  previewRequest++;
  if (!swfPlayer || swfPlayer.hidden) return;
  swfPlayer.hidden = true;
  swfPlayer.src = 'about:blank'; // Stops the movie and its sound.
}

function stopPlayback(reset = false) {
  playing = false;
  lastTick = null;
  timeAccumulator = 0;
  if (animationRequest) cancelAnimationFrame(animationRequest);
  animationRequest = 0;
  if (reset) {
    clearPreviewState();
    playhead = activeScene()?.startFrame ?? 1;
  }
  renderAll();
}

function leavePreview() {
  clearPreviewState();
  stopPlayback();
  elements.canvas.focus({ preventScroll: true });
}

function togglePreviewMode() {
  if (previewMode) {
    leavePreview();
    return;
  }
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  if (usesSwfPlayer()) {
    showSwfPlayer();
    return;
  }
  previewHiddenIds.clear();
  symbolClocks.clear();
  hoveredButtonId = null;
  pressedButtonId = null;
  rememberPreviewOrigin();
  previewMode = true;
  playhead = activeScene()?.startFrame ?? 1;
  renderAll();
  showStatus('Preview mode active');
  // Preview plays the movie, as Flash's Test Movie does; Pause stops it at the current frame.
  // The stored preference `swoof-studio.preview-autoplay = off` opens Preview on a still frame.
  if (previewAutoplay()) playFrom(playhead);
  else dispatchFrameEvents();
}

function previewAutoplay() {
  try {
    return localStorage.getItem('swoof-studio.preview-autoplay') !== 'off';
  } catch {
    return true;
  }
}

// Time one playback tick may spend catching up on late frames before it drops the rest.
const CATCH_UP_BUDGET_MS = 12;

function playbackTick(now) {
  animationRequest = 0;
  if (!playing) return;
  if (lastTick === null) lastTick = now;
  timeAccumulator += Math.min(250, now - lastTick);
  lastTick = now;
  const scene = activeScene();
  if (!scene) {
    stopPlayback();
    return;
  }

  const frameDuration = 1000 / project.stage.frameRate;
  const steps = Math.floor(timeAccumulator / frameDuration);
  if (steps > 0) {
    timeAccumulator -= steps * frameDuration;
    const hasEvents = [...project.scenes, ...project.symbols].some(owner => owner.events?.length);
    // Frame events must see every frame, so a late tick catches up frame by frame. Catching up
    // stops once this tick has used its budget: a heavy movie then slows down, as Flash Player
    // does, instead of rendering a growing backlog and never letting the page paint or answer
    // input. Light movies still catch up exactly.
    const increment = hasEvents ? 1 : steps;
    const tickStart = performance.now();
    for (let step = 0; step < steps && playing && !sceneTransition.active; step += increment) {
      if (step > 0 && performance.now() - tickStart > CATCH_UP_BUDGET_MS) break;
      const current = activeScene();
      const next = advancePlayhead(current, playhead, increment);
      if (next.finished) {
        playhead = next.frame;
        stopPlayback();
        return;
      }
      if (current.loop && playhead + increment > current.durationFrames) {
        symbolClocks.clear();
        previewAudio.reset();
        eventDispatcher.reenter([]);
      }
      playhead = next.frame;
      renderCanvas();
      if (hasEvents) dispatchFrameEvents(true);
    }
    timeline.readout(playhead);
    if (selectedElementIds.length) renderInspector();
  }
  schedulePlayback();
}

function startPlayback() {
  if (sceneTransition.active) return;
  if (playing) {
    stopPlayback();
    return;
  }
  if (usesSwfPlayer()) {
    if (swfPlayer && !swfPlayer.hidden) leavePreview();
    else showSwfPlayer();
    return;
  }
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) {
    const minimum = pendingPath.kind === 'polygon' ? 3 : 2;
    if (pendingPath.points.length < minimum) {
      showStatus(`Finish the drawing or add ${minimum - pendingPath.points.length} more point${minimum - pendingPath.points.length === 1 ? '' : 's'} before preview`, true);
      return;
    }
    finishPendingPath(pendingPath.kind === 'polygon');
  }
  const scene = activeScene();
  if (!scene) return;
  if (playhead >= scene.durationFrames) eventDispatcher.reenter([]);
  playFrom(playhead >= scene.durationFrames ? scene.startFrame ?? 1 : playhead);
}

function playFrom(frame) {
  rememberPreviewOrigin();
  if (animationRequest) cancelAnimationFrame(animationRequest);
  animationRequest = 0;
  playhead = frame;
  previewMode = true;
  playing = true;
  lastTick = null;
  timeAccumulator = 0;
  renderAll();
  dispatchFrameEvents();
}

function createShape(type, geometry = {}) {
  const scene = activeScene();
  const layer = activeLayer();
  if (!scene || !layer) return;
  if (layer.locked) {
    showStatus('Unlock the active layer before drawing on it', true);
    return;
  }
  stopPlayback();
  const isCircle = type === 'circle';
  const width = geometry.width ?? (isCircle ? 96 : type === 'line' || type === 'curve' ? 160 : 140);
  const height = geometry.height ?? (isCircle ? 96 : type === 'line' || type === 'curve' ? 100 : 110);
  const label = ({
    roundedRectangle: 'Rounded rectangle',
    hexagon: 'Hexagon',
    ellipse: 'Ellipse',
  })[type] || `${type[0].toUpperCase()}${type.slice(1)}`;
  const element = {
    id: makeId('element'),
    name: `${label} ${scene.elements.length + 1}`,
    type,
    layerId: layer.id,
    x: geometry.x ?? workingStage().width / 2,
    y: geometry.y ?? workingStage().height / 2,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    rotation: geometry.rotation ?? 0,
    skew: 0,
    opacity: 1,
    fill: ['circle', 'star'].includes(type) ? '#f2b85c' : type === 'ellipse' ? '#7f9cff' : '#56d4ad',
    stroke: '#e8f3ef',
    strokeWidth: 2,
    text: '',
    fontFamily: 'Arial',
    fontSize: 32,
    textColor: '#f4f6fb',
    textAlign: 'center',
    bold: false,
    buttonAction: null,
    keyframes: [],
  };
  if (type === 'control') {
    element.control = geometry.control;
    element.parameters = defaultControlParameters(element.control);
    const prefix = element.control[0].toLowerCase() + element.control.slice(1);
    let index = 1;
    while (scene.elements.some(item => item.name === prefix + index)) index++;
    element.name = prefix + index;
    if (element.control === 'RadioButton') element.parameters.data = element.name;
  }
  if (type === 'bitmap') {
    element.assetId = geometry.asset.id;
    element.fit = 'contain';
    element.name = geometry.asset.name.slice(0, 48);
  }
  if (type === 'symbol') {
    element.symbolId = geometry.symbol.id;
    element.name = geometry.symbol.name;
  }
  startTrack(element, playhead);
  scene.elements.push(element);
  selectedElementIds = [element.id];
  activeTool = 'select';
  renderAll();
  showStatus(`${element.name} created`);
}

function createText(geometry = {}) {
  const scene = activeScene();
  const layer = activeLayer();
  if (!scene || !layer) return;
  if (layer.locked) {
    showStatus('Unlock the active layer before drawing on it', true);
    return;
  }
  stopPlayback();
  const element = {
    id: makeId('element'),
    name: `Text ${scene.elements.length + 1}`,
    type: 'text',
    layerId: layer.id,
    text: 'Type your text',
    fontFamily: 'Arial',
    fontSize: 32,
    textColor: '#f4f6fb',
    textAlign: 'center',
    bold: false,
    x: geometry.x ?? workingStage().width / 2,
    y: geometry.y ?? workingStage().height / 2,
    width: geometry.width ?? 280,
    height: geometry.height ?? 72,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    skew: 0,
    opacity: 1,
    fill: '#f4f6fb',
    stroke: '#f4f6fb',
    strokeWidth: 0,
    buttonAction: null,
    keyframes: [],
  };
  startTrack(element, playhead);
  scene.elements.push(element);
  selectedElementIds = [element.id];
  activeTool = 'select';
  renderAll();
  openTextEditor(element);
}

function updateTextEditorPosition() {
  const element = activeScene()?.elements.find(item => item.id === editingTextElementId);
  if (!element) {
    elements.textEditLayer.hidden = true;
    return;
  }
  elements.textEditLayer.hidden = false;
  const pose = poseAt(element, playhead);
  const canvasRect = elements.canvas.getBoundingClientRect();
  const layerRect = elements.textEditLayer.getBoundingClientRect();
  const input = elements.textEditInput;
  const { a, b, c, d } = matrixComponents(pose);
  input.style.left = `${canvasRect.left - layerRect.left + (pose.x / workingStage().width) * canvasRect.width}px`;
  input.style.top = `${canvasRect.top - layerRect.top + (pose.y / workingStage().height) * canvasRect.height}px`;
  input.style.width = `${(pose.width / workingStage().width) * canvasRect.width}px`;
  input.style.height = `${(pose.height / workingStage().height) * canvasRect.height}px`;
  input.style.transform = `translate(-50%, -50%) matrix(${a}, ${b}, ${c}, ${d}, 0, 0)`;
  input.style.fontFamily = editorFieldFont(element, pose);
  input.style.fontSize = `${pose.fontSize * canvasRect.width / workingStage().width}px`;
  input.style.fontWeight = pose.bold ? '700' : '400';
  input.style.textAlign = pose.textAlign;
  input.style.color = pose.textColor;
  input.style.opacity = '1';
}

function openTextEditor(element) {
  const scene = activeScene();
  if (element.type !== 'text' || !visibleAt(element, playhead)) return;
  if (isElementLocked(scene, element)) {
    showStatus('Unlock the layer to edit this text', true);
    return;
  }
  if (editingTextElementId && editingTextElementId !== element.id) closeTextEditor(true);
  if (playing) stopPlayback();
  selectedElementIds = [element.id];
  activeTool = 'select';
  editingTextElementId = element.id;
  originalTextDuringEdit = { text: element.text, keyframes: structuredClone(element.keyframes), field: structuredClone(element.field) };
  elements.textEditInput.value = fieldText(element, poseAt(element, playhead));
  renderAll();
  updateTextEditorPosition();
  elements.textEditInput.focus();
  elements.textEditInput.select();
}

function closeTextEditor(commit) {
  const element = activeScene()?.elements.find(item => item.id === editingTextElementId);
  if (element && !commit) Object.assign(element, originalTextDuringEdit);
  editingTextElementId = null;
  originalTextDuringEdit = null;
  elements.textEditLayer.hidden = true;
  renderAll();
}

function finishPendingPath(closed = false) {
  if (!pendingPath) return;
  const drawing = pendingPath;
  const scene = activeScene();
  const layer = activeLayer();
  if (!scene || !layer) {
    pendingPath = null;
    showStatus('No active scene is available for this path', true);
    renderAll();
    return;
  }
  if (layer.locked) {
    pendingPath = null;
    showStatus('Unlock the active layer before drawing on it', true);
    renderAll();
    return;
  }
  const isClosed = closed || drawing.kind === 'polygon';
  if (drawing.points.length < (isClosed ? 3 : 2)) {
    renderAll();
    showStatus(isClosed ? 'A closed shape needs at least three points' : 'A path needs at least two points', true);
    return;
  }
  pendingPath = null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const contour of [drawing.points, ...(drawing.subpaths ?? [])]) {
    for (const point of contour) {
      minX = Math.min(minX, point.x, point.x + point.handleIn.x, point.x + point.handleOut.x);
      maxX = Math.max(maxX, point.x, point.x + point.handleIn.x, point.x + point.handleOut.x);
      minY = Math.min(minY, point.y, point.y + point.handleIn.y, point.y + point.handleOut.y);
      maxY = Math.max(maxY, point.y, point.y + point.handleIn.y, point.y + point.handleOut.y);
    }
  }
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const element = {
    id: makeId('element'),
    name: `${({ polygon: 'Polygon', brush: 'Brush', pencil: 'Pencil', bucket: 'Fill' })[drawing.kind] ?? 'Path'} ${(scene?.elements.length ?? 0) + 1}`,
    type: 'path',
    layerId: layer.id,
    points: drawing.points.map(point => ({
      x: point.x - centerX,
      y: point.y - centerY,
      handleIn: { x: point.handleIn.x, y: point.handleIn.y },
      handleOut: { x: point.handleOut.x, y: point.handleOut.y },
    })),
    closed: isClosed,
    x: centerX,
    y: centerY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    skew: 0,
    opacity: 1,
    fill: '#7f9cff',
    stroke: '#e8f3ef',
    strokeWidth: 3,
    text: '',
    fontFamily: 'Arial',
    fontSize: 32,
    textColor: '#f4f6fb',
    textAlign: 'center',
    bold: false,
    buttonAction: null,
    keyframes: [],
  };
  if (['brush', 'pencil', 'bucket'].includes(drawing.kind)) {
    element.stroke = drawing.color;
    element.fill = drawing.color;
    element.strokeWidth = drawing.kind === 'pencil' ? drawing.size : 0;
    if (drawing.gradient) element.gradient = structuredClone(drawing.gradient);
    if (drawing.subpaths?.length) element.subpaths = drawing.subpaths.map(ring => ring.map(point =>
      ({ ...point, x: point.x - centerX, y: point.y - centerY })));
  }
  startTrack(element, playhead);
  scene.elements.push(element);
  if (!['brush', 'pencil', 'bucket'].includes(drawing.kind)) activeTool = 'select';
  selectedElementIds = [element.id];
  renderAll();
  showStatus(`${element.name} created`);
}

function cancelPendingPath() {
  if (!pendingPath) return;
  pendingPath = null;
  renderAll();
  showStatus('Path drawing cancelled');
}

function removeSelectedElement() {
  const scene = activeScene();
  const members = selectedMembers(scene);
  if (!members.length || isInteractivePreview()) return;
  if (members.some(item => isElementLocked(scene, item))) {
    showStatus('Unlock the layer before deleting these objects', true);
    return;
  }
  if (editingTextElementId) closeTextEditor(true);
  removeObjects(scene, selectedElementIds);
  selectedElementIds = [];
  renderAll();
  reportObjectEdit(members.length === 1 ? 'Element deleted' : `${members.length} elements deleted`, members);
}

function reportObjectEdit(message, previousObjects) {
  const references = scriptReferenceWarnings(project, previousObjects);
  showStatus([message, ...references].join('. '), references.length > 0);
  if (references.length) window.clearTimeout(statusTimeout);
}

function selectScene(sceneId) {
  if (playing || previewMode) stopPlayback(true);
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  if (project.scenes.some(item => item.id === sceneId)) returnViews = [];
  selectedSceneId = sceneId;
  selectedLayerId = orderedSceneLayers(activeScene()).at(-1)?.id ?? null;
  pendingLayerDeleteId = null;
  editingLayerId = null;
  selectedElementIds = [];
  playhead = activeScene()?.startFrame ?? 1;
  renderAll();
}

function addScene() {
  if (playing || previewMode) stopPlayback(true);
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  const scene = makeScene(`Scene ${project.scenes.length + 1}`);
  returnViews = [];
  project.scenes.push(scene);
  selectedSceneId = scene.id;
  selectedLayerId = scene.layers[0].id;
  pendingLayerDeleteId = null;
  editingLayerId = null;
  selectedElementIds = [];
  playhead = 1;
  renderAll();
  elements.sceneName.focus();
  elements.sceneName.select();
  showStatus(`${scene.name} added`);
}

function deleteScene() {
  if (returnViews.length) return;
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  let result;
  try {
    result = removeProjectScene(project, selectedSceneId);
  } catch (error) {
    showStatus(error.message, true);
    return;
  }
  const { removed, next } = result;
  selectedSceneId = next.id;
  selectedLayerId = orderedSceneLayers(next).at(-1)?.id ?? null;
  pendingLayerDeleteId = null;
  editingLayerId = null;
  selectedElementIds = [];
  stopPlayback(true);
  reportObjectEdit(`${removed.name} deleted`, removed.elements);
}

function renderSceneList() {
  elements.sceneList.replaceChildren();
  project.scenes.forEach((scene, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `scene-entry${scene.id === selectedSceneId ? ' is-active' : ''}`;
    button.setAttribute('aria-current', scene.id === selectedSceneId ? 'true' : 'false');
    button.addEventListener('click', () => selectScene(scene.id));

    const number = document.createElement('span');
    number.className = 'scene-index';
    number.textContent = String(index + 1).padStart(2, '0');
    const label = document.createElement('span');
    label.className = 'entry-label';
    label.textContent = scene.name;
    button.append(number, label);
    elements.sceneList.append(button);
  });
  elements.deleteScene.disabled = project.scenes.length <= 1 || isInteractivePreview();
}

function renderLayerDeletePrompt(scene) {
  const layer = pendingLayerDeleteId
    ? scene?.layers?.find(item => item.id === pendingLayerDeleteId)
    : null;
  if (!scene || !layer || scene.layers.length <= 1) {
    pendingLayerDeleteId = null;
    elements.layerDeletePrompt.hidden = true;
    return;
  }
  const count = scene.elements.filter(element => element.layerId === layer.id).length;
  if (count === 0) {
    pendingLayerDeleteId = null;
    elements.layerDeletePrompt.hidden = true;
    return;
  }
  elements.layerDeletePrompt.hidden = false;
  elements.layerDeleteMessage.textContent = `"${layer.name}" contains ${count} element${count === 1 ? '' : 's'}. Choose what to do with them:`;
  elements.layerDeleteTarget.replaceChildren();
  orderedSceneLayers(scene)
    .filter(item => item.id !== layer.id)
    .forEach(item => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      elements.layerDeleteTarget.append(option);
    });
}

const collapsedLayers = new WeakSet();
// Large scenes (imported movies can have thousands of objects) open with their layers collapsed,
// so the timeline builds one summary row per layer instead of one lane per object. A layer the
// author expands, or one holding the selection, shows its lanes.
const LARGE_SCENE = 200;
const expandedLayers = new WeakSet();
function isLayerCollapsed(scene, layer, largeTimeline) {
  if (collapsedLayers.has(layer)) return true;
  if (!largeTimeline || expandedLayers.has(layer)) return false;
  return !selectedElementIds.some(id => scene.elements.find(element => element.id === id)?.layerId === layer.id);
}

function renderLayerList() {
  const scene = activeScene();
  const focused = document.activeElement;
  const focusedRow = focused.closest('.layer-controls')?.closest('.layer-entry');
  const layerId = focusedRow?.dataset.id;
  const actionIndex = focusedRow ? [...focusedRow.querySelectorAll('.layer-controls button')].indexOf(focused) : -1;
  elements.layerList.replaceChildren();
  if (!scene) {
    elements.layerDeletePrompt.hidden = true;
    return;
  }
  const currentLayer = activeLayer();
  selectedLayerId = currentLayer?.id ?? null;
  const lockedUi = isInteractivePreview();
  const layersTopDown = [...orderedSceneLayers(scene)].reverse();
  const largeTimeline = scene.elements.length > LARGE_SCENE || scene.elements.some(element => element.keyframes.length > LARGE_SCENE);

  layersTopDown.forEach((layer, topIndex) => {
    const row = document.createElement('div');
    row.className = `layer-entry${layer.id === selectedLayerId ? ' is-active' : ''}${layer.visible === false ? ' is-hidden-layer' : ''}`;
    row.setAttribute('role', 'listitem');
    row.dataset.id = layer.id;
    const controls = document.createElement('div');
    controls.className = 'layer-controls';
    const tracks = document.createElement('div');
    tracks.className = 'layer-tracks';
    tracks.id = 'tracks-' + layer.id;
    const overview = document.createElement('div');
    overview.className = 'layer-overview';
    overview.setAttribute('aria-hidden', 'true');
    const fold = document.createElement('button');
    fold.className = 'layer-fold';
    fold.type = 'button';
    fold.setAttribute('aria-controls', tracks.id);
    function updateFold() {
      tracks.hidden = isLayerCollapsed(scene, layer, largeTimeline);
      fold.setAttribute('aria-expanded', String(!tracks.hidden));
      fold.title = (tracks.hidden ? 'Expand ' : 'Collapse ') + layer.name;
      fold.setAttribute('aria-label', fold.title);
    }
    fold.onclick = () => {
      if (tracks.hidden) {
        collapsedLayers.delete(layer);
        expandedLayers.add(layer);
      } else {
        collapsedLayers.add(layer);
        expandedLayers.delete(layer);
      }
      updateFold();
      // Collapsed layers have no lanes built; build them now.
      timeline.render(activeScene(), selectedElementIds, playhead, isInteractivePreview(), false);
    };
    updateFold();

    const main = document.createElement('div');
    main.className = 'layer-entry-main';
    if (editingLayerId === layer.id && !lockedUi) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'layer-rename-input';
      input.maxLength = 48;
      input.value = layer.name;
      input.setAttribute('aria-label', `Rename ${layer.name}`);
      const commit = () => {
        if (editingLayerId !== layer.id) return;
        editingLayerId = null;
        try {
          renameSceneLayer(scene, layer.id, input.value);
        } catch (error) {
          showStatus(error.message, true);
        }
        renderAll();
      };
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          editingLayerId = null;
          renderAll();
        }
      });
      input.addEventListener('blur', commit);
      main.append(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'layer-select-btn';
      selectBtn.textContent = layer.name;
      selectBtn.dataset.layerId = layer.id;
      selectBtn.disabled = lockedUi;
      selectBtn.setAttribute('aria-pressed', String(selectedLayerId === layer.id));
      selectBtn.title = `${layer.name} (F2 or double-click to rename)`;
      selectBtn.setAttribute('aria-keyshortcuts', 'F2');
      selectBtn.addEventListener('click', () => {
        if (selectedLayerId === layer.id) return;
        if (editingTextElementId) closeTextEditor(true);
        selectedLayerId = layer.id;
        selectedElementIds = [];
        // Keep the layer button mounted for focus and double-click rename.
        for (const entry of elements.layerList.children) {
          const active = entry.querySelector('[data-layer-id]')?.dataset.layerId === layer.id;
          entry.classList.toggle('is-active', active);
          entry.querySelector('.layer-select-btn')?.setAttribute('aria-pressed', String(active));
        }
        renderElementList();
        renderInspector();
        renderControls();
        renderCanvas();
        timeline.render(scene, selectedElementIds, playhead, false, false);
        renderSymbolLibrary(project.symbols, scene, !!returnViews.length, false, layer.locked);
        updateHistoryControls();
      });
      const beginRename = () => {
        if (isInteractivePreview()) return;
        editingLayerId = layer.id;
        renderAll();
      };
      selectBtn.addEventListener('dblclick', beginRename);
      selectBtn.addEventListener('keydown', event => {
        if (event.key === 'F2') {
          event.preventDefault();
          beginRename();
        }
      });
      main.append(selectBtn);
    }

    const actions = document.createElement('div');
    actions.className = 'layer-actions';

    const makeAction = (label, title, onClick, { disabled = false, active = false } = {}) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `layer-action-btn${active ? ' is-on' : ''}`;
      btn.textContent = label;
      btn.title = title;
      btn.setAttribute('aria-label', title + ' · ' + layer.name);
      btn.disabled = lockedUi || disabled;
      btn.addEventListener('click', onClick);
      return btn;
    };

    const upBtn = makeAction('↑', 'Move layer up', () => {
      reorderSceneLayer(scene, layer.id, 'up');
      renderAll();
    }, { disabled: topIndex === 0 });

    const downBtn = makeAction('↓', 'Move layer down', () => {
      reorderSceneLayer(scene, layer.id, 'down');
      renderAll();
    }, { disabled: topIndex === layersTopDown.length - 1 });

    const visBtn = makeAction('', layer.visible === false ? 'Show layer' : 'Hide layer', () => {
      layer.visible = layer.visible === false;
      if (!layer.visible && selectedMembers(scene).some(item => item.layerId === layer.id)) {
        selectedElementIds = [];
      }
      renderAll();
    }, { active: layer.visible === false });
    visBtn.append(layerIcon(layer.visible === false ? 'hidden' : 'visible'));
    visBtn.classList.add(layer.visible === false ? 'layer-show' : 'layer-hide');
    visBtn.setAttribute('aria-pressed', String(layer.visible === false));

    const lockBtn = makeAction('', layer.locked ? 'Unlock layer' : 'Lock layer', () => {
      layer.locked = !layer.locked;
      if (layer.locked && editingTextElementId) {
        const editing = scene.elements.find(item => item.id === editingTextElementId);
        if (editing?.layerId === layer.id) closeTextEditor(true);
      }
      renderAll();
    }, { active: layer.locked });
    lockBtn.append(layerIcon(layer.locked ? 'locked' : 'unlocked'));
    lockBtn.classList.add(layer.locked ? 'layer-unlock' : 'layer-lock');
    lockBtn.setAttribute('aria-pressed', String(layer.locked));

    const delBtn = makeAction('×', 'Delete layer', () => {
      if (scene.layers.length <= 1) {
        showStatus('A scene must keep at least one layer', true);
        return;
      }
      const hasElements = scene.elements.some(element => element.layerId === layer.id);
      if (hasElements) {
        pendingLayerDeleteId = layer.id;
        renderLayerDeletePrompt(scene);
        elements.layerDeleteTarget.focus();
        return;
      }
      removeSceneLayer(scene, layer.id);
      if (selectedLayerId === layer.id) {
        selectedLayerId = orderedSceneLayers(scene).at(-1)?.id ?? null;
      }
      renderAll();
      showStatus(`${layer.name} deleted`);
    }, { disabled: scene.layers.length <= 1 });

    actions.append(upBtn, downBtn, visBtn, lockBtn, delBtn);
    controls.append(fold, main, actions);
    row.append(controls, overview, tracks);
    elements.layerList.append(row);
  });

  if (layerId && !editingLayerId) {
    const row = [...elements.layerList.children].find(entry => entry.dataset.id === layerId);
    const action = row?.querySelectorAll('.layer-controls button')[actionIndex];
    const next = action && !action.disabled ? action : (row ?? elements.layerList.querySelector('.is-active'))?.querySelector('.layer-select-btn');
    next?.focus();
  }
  elements.addLayer.disabled = lockedUi;
  renderLayerDeletePrompt(scene);
}

function selectedMembers(scene = activeScene()) {
  return scene?.elements.filter(item => selectedElementIds.includes(item.id)) ?? [];
}

function selectObjects(items, extend) {
  const first = extend && selectedMembers()[0];
  if (first && items.some(item => item.layerId !== first.layerId)) {
    showStatus('Select objects on the same layer', true);
    return;
  }
  const ids = items.map(item => item.id);
  if (!extend) selectedElementIds = ids;
  else if (ids.every(id => selectedElementIds.includes(id))) selectedElementIds = selectedElementIds.filter(id => !ids.includes(id));
  else selectedElementIds = [...new Set([...selectedElementIds, ...ids])];
  if (items.length) selectedLayerId = items[0].layerId;
  if (selectedElementIds.length === 1) preferredSymbol = selectedElement()?.symbolId;
}

function renderElementList() {
  const scene = activeScene();
  const members = selectedMembers(scene);
  const locked = isInteractivePreview() || !members.length || isElementLocked(scene, members[0]);
  const wholeGroup = members[0]?.groupId && members.every(item => item.groupId === members[0].groupId) &&
    groupMembers(scene, members[0]).length === members.length;
  elements.groupObjects.disabled = locked || members.length < 2 || wholeGroup;
  elements.ungroupObjects.disabled = locked || !members.some(item => item.groupId);
  elements.raiseObjects.disabled = elements.lowerObjects.disabled = locked;
  elements.objectHint.hidden = scene.elements.length < 2;
  elements.elementCount.textContent = String(scene.elements.length);
  elements.emptyElements.hidden = scene.elements.length > 0;
  // The list holds a row per object (thousands in an imported movie): for large scenes, build it
  // only while its tab is open. Opening the tab builds it (see objectsPanelObserver).
  if (objectsPanel.hidden && scene.elements.length > LARGE_SCENE) return;
  renderObjects(elements.elementList, project, scene, selectedElementIds, (items, extend) => {
    selectObjects(items, extend);
    renderAll();
  }, isInteractivePreview());
}
const objectsPanel = document.querySelector('#objects-panel');
const objectsPanelObserver = new MutationObserver(() => { if (!objectsPanel.hidden) renderElementList(); });
objectsPanelObserver.observe(objectsPanel, { attributeFilter: ['hidden'] });

function arrangeObjects(operation) {
  if (isInteractivePreview() || dragState) return;
  if (editingTextElementId) closeTextEditor(true);
  const scene = activeScene();
  const members = selectedMembers(scene);
  if (!members.length) return;
  if (operation === 'group' && elements.groupObjects.disabled) return;
  try {
    if (operation === 'group') groupElements(scene, members, makeId('group'));
    else if (operation === 'ungroup') ungroupElements(scene, members);
    else if (!reorderElements(scene, members, operation === 'forward' ? 1 : -1)) {
      showStatus('Already at the edge of the stacking order');
      return;
    }
    renderAll();
  } catch (error) {
    showStatus(error.message, true);
  }
}

function renderButtonInspector(element, scene, locked) {
  const action = element.buttonAction;
  elements.inputText.checked = isEditableText(element);
  elements.inputText.disabled = locked || Boolean(action);
  elements.elementIsButton.disabled = locked || isEditableText(element);
  elements.elementIsButton.checked = Boolean(action);
  elements.buttonActionFields.hidden = !action;
  if (!action) {
    elements.buttonActionWarning.hidden = true;
    return;
  }

  elements.buttonTrigger.value = action.trigger;
  elements.buttonKey.closest('label').hidden = !isKeyTrigger(action.trigger);
  elements.buttonKey.value = action.key ?? 'Enter';
  elements.buttonSwipe.closest('label').hidden = action.trigger !== 'swipe';
  elements.buttonSwipe.value = action.direction ?? 'left';
  elements.buttonActionType.value = action.type;
  const scriptButton = document.querySelector('#button-edit-script');
  scriptButton.hidden = action.type !== 'script';
  scriptButton.disabled = locked;
  elements.buttonTargetSceneWrap.hidden = action.type !== 'gotoScene';
  elements.buttonTargetFrameWrap.hidden = action.type !== 'gotoFrame';
  const editsInput = action.type === 'editInput';
  elements.buttonTargetElementWrap.hidden = action.type !== 'toggleVisibility' && !editsInput;
  elements.jumpPlay.closest('label').hidden = !['gotoScene', 'gotoFrame'].includes(action.type);
  elements.jumpPlay.checked = Boolean(action.play);
  elements.inputOperation.closest('label').hidden = !editsInput;
  elements.inputOperation.value = action.operation || 'insert';
  elements.insertValue.closest('label').hidden = !editsInput || action.operation !== 'insert';
  elements.insertValue.value = action.value ?? '';

  elements.buttonTargetScene.replaceChildren();
  const emptySceneOption = document.createElement('option');
  emptySceneOption.value = '';
  emptySceneOption.textContent = '-- Select scene --';
  elements.buttonTargetScene.append(emptySceneOption);
  project.scenes.forEach(item => {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.name;
    elements.buttonTargetScene.append(option);
  });
  if (action.type === 'gotoScene') {
    elements.buttonTargetScene.value = action.target || '';
  }

  if (action.type === 'gotoFrame') {
    elements.buttonTargetFrame.max = String(scene.durationFrames);
    elements.buttonTargetFrame.value = action.target == null ? '' : String(action.target);
  }

  elements.buttonTargetElement.replaceChildren();
  const emptyElOption = document.createElement('option');
  emptyElOption.value = '';
  emptyElOption.textContent = '-- Select element --';
  elements.buttonTargetElement.append(emptyElOption);
  (scene?.elements ?? []).filter(item => !editsInput || item.inputText).forEach(item => {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.name;
    elements.buttonTargetElement.append(option);
  });
  if (action.type === 'toggleVisibility' || editsInput) {
    elements.buttonTargetElement.value = action.target || '';
  }

  const check = validateButtonAction(action, scene, project);
  elements.buttonActionWarning.hidden = check.valid;
  elements.buttonActionWarning.textContent = check.message;
  if (locked) {
    elements.buttonActionType.disabled = true;
    elements.buttonTargetScene.disabled = true;
    elements.buttonTargetFrame.disabled = true;
    elements.buttonTargetElement.disabled = true;
  }
}

const renderComponent = createComponentInspector(document.querySelector('#component-settings'), (name, value) => {
  const element = selectedElement();
  if (!element || isInteractivePreview() || isElementLocked(activeScene(), element)) return;
  if (element.type === 'control') {
    try {
      element.parameters = readControl({ ...element, parameters: { ...element.parameters, [name]: value } }, element.name).parameters;
    } catch (error) { showStatus(error.message, true); }
  } else if (element.component) element.component.parameters[name] = value;
  else return;
  renderAll();
});
const renderAppearance = createAppearanceInspector(elements.vectorStyleFields, (property, raw) => {
  const scene = activeScene();
  const element = selectedElement();
  if (!element || isInteractivePreview() || isElementLocked(scene, element) || !visibleAt(element, playhead)) return;
  try {
    updatePoseProperty(element, property, readAppearance(property, raw));
  } catch (error) {
    showStatus(error.message, true);
  }
  renderAll();
});

let lastInspectedId;
function renderInspector() {
  transitionInspector.render();
  const scene = activeScene();
  const element = selectedElement();
  const previewLocked = isInteractivePreview();
  if (scene) {
    elements.sceneLoop.checked = scene.loop;
    elements.sceneName.value = scene.name;
    elements.sceneDuration.value = String(scene.durationFrames);
    elements.sceneStartFrame.max = String(scene.durationFrames);
    elements.sceneStartFrame.value = String(scene.startFrame ?? 1);
  }
  elements.sceneLoop.disabled = previewLocked;
  elements.sceneName.disabled = previewLocked;
  elements.sceneDuration.disabled = previewLocked;
  elements.sceneStartFrame.disabled = previewLocked;
  elements.stageWidth.value = String(workingStage().width);
  elements.stageHeight.value = String(workingStage().height);
  elements.stageFps.value = String(project.stage.frameRate);
  elements.stageBackground.value = project.stage.background;
  elements.stageWidth.disabled = previewLocked;
  elements.stageHeight.disabled = previewLocked;
  elements.stageFps.disabled = previewLocked;
  elements.stageBackground.disabled = previewLocked;

  const elementLocked = element ? isElementLocked(scene, element) : false;
  const trackLocked = previewLocked || elementLocked;
  const formLocked = trackLocked || (element && !visibleAt(element, playhead));
  if (lastInspectedId !== element?.id) {
    elements.buttonActionFields.closest('details').open = Boolean(element?.buttonAction);
    elements.maskSource.closest('details').open = Boolean(element?.maskId);
    lastInspectedId = element?.id;
  }
  elements.noSelection.hidden = selectedElementIds.length < 2;
  if (!elements.noSelection.hidden) {
    elements.noSelection.querySelector('strong').textContent = `${selectedElementIds.length} objects selected`;
  }
  elements.elementForm.hidden = !element;
  elements.deleteElement.disabled = previewLocked || !selectedElementIds.length || selectedMembers().some(item => isElementLocked(scene, item));
  elements.addKeyframe.disabled = !element || trackLocked;
  elements.frameEdit.disabled = previewLocked;
  for (const option of elements.frameEdit.options) {
    if (option.parentElement.label === 'Active layer') option.disabled = activeLayer()?.locked ?? true;
    if (option.parentElement.label === 'Selected track') option.disabled = !element || trackLocked;
  }

  if (!element) return;
  const pose = poseAt(element, playhead);
  elements.elementType.textContent = element.type === 'control' ? controlDefinitions[element.control].label : element.type;
  elements.elementLayer.replaceChildren();
  [...orderedSceneLayers(scene)].reverse().forEach(layer => {
    const option = document.createElement('option');
    option.value = layer.id;
    option.textContent = layer.locked ? `${layer.name} (locked)` : layer.name;
    elements.elementLayer.append(option);
  });
  elements.elementLayer.value = element.layerId;
  const candidates = maskCandidates(scene, element);
  elements.maskSource.replaceChildren(new Option(candidates.length ? 'None' : 'Add a closed shape or symbol first', ''),
    ...candidates.map(source => new Option(`${source.name} · ${findElementLayer(scene, source).name}`, source.id)));
  elements.maskSource.value = element.maskId ?? '';
  const masked = scene.elements.filter(item => item.maskId === element.id);
  elements.maskUsage.hidden = !masked.length;
  elements.maskUsage.textContent = masked.length ? `Mask for ${masked.map(item => item.name).join(', ')}. Only its outline is shown when selected.` : '';
  elements.elementLockedWarning.hidden = !elementLocked;
  elements.elementForm.elements.namedItem('element-name').value = element.name;
  for (const [property, value] of Object.entries(pose)) {
    const input = elements.elementForm.querySelector(`[data-property="${property}"]`);
    if (input) {
      input.value = typeof value === 'number' ? formatNumber(value) : String(value);
    }
  }
  for (const input of elements.elementForm.querySelectorAll('[data-shape-property]')) {
    const name = input.dataset.shapeProperty;
    const corner = name === 'cornerRadius';
    input.parentElement.hidden = element.type !== (corner ? 'roundedRectangle' : 'star');
    if (!input.parentElement.hidden) input.value = formatNumber(shapePropertyValue(name, pose));
  }
  const boldInput = elements.elementForm.querySelector('[data-property="bold"]');
  boldInput.checked = Boolean(pose.bold);
  const isText = element.type === 'text';
  elements.instanceSettings.hidden = element.type !== 'symbol';
  if (element.type === 'symbol') {
    document.querySelector('#instance-scripts').disabled = formLocked;
    const definition = project.symbols.find(item => item.id === element.symbolId);
    elements.instanceMode.value = element.symbolMode ?? '';
    elements.instanceFirst.value = element.firstFrame ?? '';
    elements.instanceFirst.placeholder = String(definition.startFrame);
    elements.instanceFirst.max = String(definition.durationFrames);
  }
  const isControl = element.type === 'control';
  document.querySelector('#authored-control-settings').hidden = !isControl;
  if (isControl) {
    document.querySelector('#control-variable').value = element.variable ?? '';
    document.querySelector('#control-actions').disabled = formLocked || !controlDefinitions[element.control].events.length;
  }
  elements.buttonActionFields.closest('details').hidden = isControl;
  renderComponent(element,
    element.type === 'symbol' ? project.symbols.find(item => item.id === element.symbolId) : null, { locked: formLocked });
  const bitmap = element.type === 'bitmap';
  document.querySelector('#bitmap-settings').hidden = !bitmap;
  document.querySelector('#bitmap-crop').hidden = !bitmap || element.fit !== 'cover';
  if (bitmap) {
    document.querySelector('#bitmap-fit').value = element.fit;
    document.querySelector('#bitmap-crop-x').value = element.cropX ?? 50;
    document.querySelector('#bitmap-crop-y').value = element.cropY ?? 50;
  }
  elements.vectorStyleFields.hidden = isControl || bitmap || isText || element.type === 'symbol';
  if (!elements.vectorStyleFields.hidden) renderAppearance(element, pose);
  elements.textStyleFields.hidden = element.type === 'symbol' || !isText && !element.buttonAction && !pose.text;
  elements.inputText.closest('label').hidden = !isText;
  const settings = document.querySelector('#text-field-settings');
  settings.hidden = !isText;
  if (isText) {
    const field = element.field ?? {};
    for (const input of settings.querySelectorAll('[data-text-field]')) {
      const name = input.dataset.textField;
      if (input.type === 'checkbox') {
        input.checked = field[name] ?? (name === 'selectable' ? isEditableText(element) : ['multiline', 'wordWrap'].includes(name));
      } else input.value = field[name] ?? (name === 'maxLength' ? 0 : '');
    }
    elements.elementForm.querySelector('[data-property="text"]').value = fieldText(element, pose);
  }
  elements.textContentLabel.textContent = isText ? (element.field?.html ? 'HTML source' : 'Text') : 'Label';
  const keyframes = [...element.keyframes].sort((a, b) => a.frame - b.frame);
  const tweenKeyframe = [...keyframes].reverse().find(keyframe => keyframe.frame <= playhead);
  const nextKeyframe = keyframes.find(key => key.frame > playhead);
  const hasNextKeyframe = tweenKeyframe && nextKeyframe && !nextKeyframe.blank;
  elements.tweenEasing.value = tweenKeyframe?.tween || 'linear';
  elements.elementForm.querySelectorAll('input, textarea, select').forEach(input => {
    input.disabled = formLocked;
  });
  elements.maskSource.disabled = formLocked || !candidates.length;
  elements.tweenEasing.disabled = formLocked || !hasNextKeyframe;
  renderButtonInspector(element, scene, formLocked);
}

const timeline = createTimeline(elements, {
  renderLayers: renderLayerList,
  seek: scrubFrame,
  clipName: clip => project.assets.find(asset => asset.id === clip.assetId).name,
  editClip: id => mediaLibrary.selectClip(id),
  editEvent: (frame, type) => openEventEditor(activeScene(), frame, type),
  select(id, frame) {
    const element = activeScene().elements.find(item => item.id === id);
    if (!element || isInteractivePreview()) return;
    if (editingTextElementId) closeTextEditor(true);
    preferredSymbol = element.symbolId;
    selectedElementIds = [id];
    selectedLayerId = element.layerId;
    if (frame !== undefined) playhead = frame;
    renderAll();
  },
});

function scrubFrame(frame) {
  if (isInteractivePreview() || dragState || pendingPath) return;
  if (editingTextElementId) closeTextEditor(true);
  const scene = activeScene();
  const next = Math.max(1, Math.min(scene.durationFrames, Math.round(frame)));
  if (next === playhead) return;
  playhead = next;
  timeline.readout(playhead);
  renderInspector();
  renderControls();
  renderCanvas();
  history.updateView({ ...authoringView(), returnViews: [...returnViews] });
}

function renderControls() {
  const locked = isInteractivePreview();
  mediaLibrary.render();
  const startFrame = activeScene()?.startFrame ?? 1;
  elements.playButton.disabled = sceneTransition.active;
  elements.playButton.classList.toggle('is-playing', playing);
  elements.playButton.textContent = playing ? 'Pause' : 'Play';
  elements.playButton.setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
  elements.previewButton.classList.toggle('is-active', previewMode);
  elements.previewButton.setAttribute('aria-pressed', String(previewMode));
  elements.previewButton.textContent = previewMode ? 'Exit preview' : 'Preview';
  elements.stopButton.disabled = !playing && !previewMode && playhead === startFrame;
  elements.previewBadge.hidden = !locked;
  elements.previewBadge.textContent = playing ? 'PREVIEWING' : 'PREVIEW MODE';
  elements.deleteScene.disabled = project.scenes.length <= 1 || locked || !!returnViews.length;
  const canFinishPath = !locked && !!pendingPath && ['pen', 'polygon'].includes(activeTool) &&
    pendingPath.points.length >= (pendingPath.kind === 'polygon' ? 3 : 2);
  elements.finishPath.hidden = !canFinishPath;
  elements.finishPath.textContent = pendingPath?.kind === 'polygon' ? 'Finish shape' : 'Open path';
  elements.closePath.hidden = !(!locked && ['pen', 'polygon'].includes(activeTool) && pendingPath?.points.length >= 3);
  elements.closePath.textContent = pendingPath?.kind === 'polygon' ? 'Close shape' : 'Close path';
  const currentEl = selectedElement();
  const currentLocked = currentEl ? isElementLocked(activeScene(), currentEl) : false;
  elements.editText.disabled = locked || currentLocked || currentEl?.type !== 'text' || !visibleAt(currentEl, playhead) || !!editingTextElementId;
  paintOptions.hidden = locked || !['pencil', 'brush', 'eraser', 'bucket', 'ink'].includes(activeTool);
  paintColor.parentElement.hidden = activeTool === 'eraser';
  paintSize.parentElement.hidden = activeTool === 'bucket';
  elements.canvas.dataset.tool = activeTool;
  for (const button of elements.toolButtons) {
    const active = button.dataset.tool === activeTool;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
    button.disabled = locked;
  }
}

function showToolHint(tool) {
  if (paintHints[tool]) return showStatus(paintHints[tool]);
  if (Object.hasOwn(controlDefinitions, tool)) {
    showStatus(`Click to place a ${controlDefinitions[tool].label.toLowerCase()}, or drag to set its size.`);
  } else if (tool === 'pen') {
    showStatus(selectedElement()?.type === 'path'
      ? 'Drag anchors or handles to edit this path; click empty stage to draw another.'
      : 'Click to add anchors, drag anchors for curves, then close or finish the path.');
  } else if (tool === 'polygon') {
    showStatus('Click to place polygon points; close it or choose Finish shape.');
  } else if (tool === 'ellipse') {
    showStatus('Drag to draw an ellipse; hold Shift for a circle. Click for a default size.');
  } else if (tool === 'text') {
    showStatus('Drag to set the text box size, or click for a default box. Text editing opens immediately.');
  } else if (['rectangle', 'roundedRectangle', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'curve', 'line'].includes(tool)) {
    const label = tool === 'roundedRectangle' ? 'rounded rectangle' : tool;
    showStatus(`Drag on the stage to draw a ${label}; click for a default size.`);
  }
}

function setIfChanged(target, property, value) {
  if (target[property] !== value) target[property] = value;
}

function renderCanvas() {
  const scene = activeScene();
  if (!scene) return;
  const stage = workingStage();
  const inPreview = isInteractivePreview();
  setIfChanged(elements.stageMat.style, 'aspectRatio', `${stage.width} / ${stage.height}`);
  canvasRenderer.render({
    stage, scene, assets: project.assets, symbols: project.symbols, clocks: symbolClocks, playhead, selection: selectedElement(),
    groupBounds: !inPreview && selectedElementIds.length > 1 ? selectionBounds(scene, selectedMembers(scene), playhead) : null,
    activeTool, editingTextElementId,
    inPreview, previewHiddenIds, pressedButtonId, hoveredButtonId, dragState, pendingPath,
  });
  previewAudio.sync(project.assets, canvasRenderer.previewTimelines(), project.stage.frameRate, playing && !sceneTransition.active && !document.hidden);
  // Written only when changed: same-value writes still invalidate layout on every played frame.
  setIfChanged(elements.canvas.style, 'cursor', inPreview && hoveredButtonId ? 'pointer' : '');
  setIfChanged(elements.emptyStage, 'hidden', scene.elements.length > 0 || dragState?.mode === 'draw' || !!pendingPath);
  setIfChanged(elements.stageSceneName, 'textContent', scene.name);
  setIfChanged(elements.stageSizeLabel, 'textContent', `${stage.width} x ${stage.height}`);
  setIfChanged(elements.stageFpsLabel, 'textContent', `${stage.frameRate} FPS`);
}

function moveHistory(direction) {
  if (isInteractivePreview() || editingTextElementId || dragState || pendingPath) return;
  const state = history.move(direction);
  if (!state) return;
  Object.assign(project, state.project);
  restoreView(state);
  returnViews = [...state.returnViews];
  pendingLayerDeleteId = null;
  editingLayerId = null;
  renderAll();
}

function renderAll() {
  syncEmbeddedFonts(project.scripts, renderCanvas);
  renderSceneList();
  document.querySelector('#timeline-kind').textContent = returnViews.length ? 'Symbol definition' : 'Active scene';
  document.querySelector('#artboard-title').textContent = returnViews.length ? 'Symbol artboard' : 'Stage';
  renderSymbolLibrary(project.symbols, activeScene(), !!returnViews.length,
    isInteractivePreview() || !!dragState, activeLayer()?.locked, preferredSymbol);
  preferredSymbol = null;
  renderElementList();
  renderInspector();
  timeline.render(activeScene(), selectedElementIds, playhead, isInteractivePreview());
  renderControls();
  renderCanvas();
  updateTextEditorPosition();
  updateHistoryControls();
  projectSession.changed(history.version);
}

function updateHistoryControls() {
  const canRecord = !isInteractivePreview() && !editingTextElementId && !dragState && !pendingPath;
  if (canRecord) history.record(project, { ...authoringView(), returnViews: [...returnViews] });
  elements.undo.disabled = !canRecord || !history.canMove(-1);
  elements.redo.disabled = !canRecord || !history.canMove(1);
}

function setPoseFromInput(input) {
  const property = input.dataset.property;
  const scene = activeScene();
  const element = selectedElement();
  if (!scene || !element || !property) return;
  if (isElementLocked(scene, element)) {
    showStatus('Unlock the layer before editing this element', true);
    renderAll();
    return;
  }
  if (property === 'name') {
    const name = input.value.trim();
    if (!name) {
      showStatus('Element name cannot be empty', true);
      renderAll();
      return;
    }
    if (name !== element.name) {
      const previous = { name: element.name };
      element.name = name;
      reportObjectEdit(`Renamed to ${name}`, [previous]);
    }
  } else if (property === 'bold') {
    updatePoseProperty(element, 'bold', input.checked);
  } else if (['fill', 'stroke', 'text', 'fontFamily', 'textColor', 'textAlign'].includes(property)) {
    updatePoseProperty(element, property, input.value);
  } else {
    try {
      setNumericPoseAtFrame(element, playhead, property, input.valueAsNumber, workingStage());
    } catch (error) {
      showStatus(error.message, true);
    }
  }
  renderAll();
}

function updateStageProperty(input) {
  const property = input.dataset.stageProperty;
  if (!property) return;
  if (property === 'background') {
    project.stage.background = input.value;
    renderAll();
    return;
  }
  try {
    setStageNumber(project, activeScene(), property, input.valueAsNumber);
  } catch (error) {
    showStatus(error.message, true);
  }
  renderAll();
}

function updateSceneProperty(input) {
  const scene = activeScene();
  if (!scene) return;
  if (input.id === 'scene-name') {
    const name = input.value.trim();
    if (!name) {
      showStatus('Timeline name cannot be empty', true);
      renderAll();
      return;
    }
    scene.name = name;
  } else if (input.id === 'scene-loop') {
    scene.loop = input.checked;
  } else if (input.id === 'scene-duration') {
    const duration = input.valueAsNumber;
    try {
      resizeScene(scene, duration, project);
    } catch (error) {
      showStatus(error.message, true);
      renderAll();
      return;
    }
    playhead = Math.min(playhead, duration);
  } else if (input.id === 'scene-start-frame') {
    try {
      setStartFrame(scene, input.valueAsNumber);
    } catch (error) {
      showStatus(error.message, true);
    }
  }
  renderAll();
}

function editFrames(operation) {
  const scene = activeScene();
  if (!scene || isInteractivePreview()) return;
  if (editingTextElementId) closeTextEditor(true);
  try {
    if (operation === 'events') { openEventEditor(scene, playhead); return; }
    if (operation === 'insertFrame' || operation === 'removeFrame') {
      playhead = editSceneFrame(scene, playhead, operation === 'insertFrame', project);
    } else if (operation === 'layerKey' || operation === 'layerBlank') {
      keyLayer(scene, activeLayer(), playhead, operation === 'layerBlank');
    } else {
      playhead = editTrack(scene, selectedElement(), playhead, operation);
    }
    renderAll();
  } catch (error) {
    showStatus(error.message, true);
  }
}

function updateTweenEasing() {
  const scene = activeScene();
  const element = selectedElement();
  if (!scene || !element || isElementLocked(scene, element)) return;
  const keyframes = [...element.keyframes].sort((a, b) => a.frame - b.frame);
  const keyframe = [...keyframes].reverse().find(item => item.frame <= playhead);
  if (!keyframe || !keyframes.some(item => item.frame > keyframe.frame)) return;
  keyframe.tween = elements.tweenEasing.value;
  renderAll();
}

function pointerToStage(event) {
  const rect = elements.canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * workingStage().width / rect.width,
    y: (event.clientY - rect.top) * workingStage().height / rect.height,
  };
}

function findScaleHandle(pose, point) {
  const unit = stageUnitsPerCssPixel(elements.canvas);
  let nearest;
  let distance = 7 * unit;
  for (const handle of transformHandles(pose, unit)) {
    const world = pointToWorld(handle, pose);
    const delta = Math.hypot(world.x - point.x, world.y - point.y);
    if (delta < distance) {
      nearest = handle;
      distance = delta;
    }
  }
  return nearest;
}

function isRotationHandleHit(pose, point) {
  const unit = stageUnitsPerCssPixel(elements.canvas);
  const handle = rotationHandleWorld(pose, unit);
  return Math.hypot(handle.x - point.x, handle.y - point.y) < 8 * unit;
}

function updateSelectionCursor(point) {
  const scene = activeScene();
  const element = selectedElement();
  let pose;
  if (selectedElementIds.length > 1) pose = selectionBounds(scene, selectedMembers(scene), playhead);
  else if (element && visibleAt(element, playhead) && findElementLayer(scene, element)?.visible !== false) {
    pose = poseAt(element, playhead);
  }
  let cursor = '';
  if (pose && !activeLayer()?.locked) {
    const handle = findScaleHandle(pose, point);
    if (isRotationHandleHit(pose, point)) cursor = 'crosshair';
    else if (handle) {
      const world = pointToWorld(handle, pose);
      const angle = Math.atan2(world.y - pose.y, world.x - pose.x);
      cursor = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][(Math.round(angle / (Math.PI / 4)) + 4) % 4];
    }
  }
  if (!cursor && activeTool === 'select') {
    const hit = elementAt(scene, point);
    if (hit && !isElementLocked(scene, hit)) cursor = 'move';
  }
  elements.canvas.style.cursor = cursor;
}

function findPathHandle(element, point) {
  const pose = poseAt(element, playhead);
  const threshold = 12 * stageUnitsPerCssPixel(elements.canvas);
  for (let index = 0; index < pose.points.length; index += 1) {
    const anchor = pose.points[index];
    const worldAnchor = pointToWorld(anchor, pose);
    if (Math.hypot(worldAnchor.x - point.x, worldAnchor.y - point.y) < threshold) {
      return { mode: 'path-anchor', index };
    }
    for (const side of ['in', 'out']) {
      const handle = anchor[`handle${side === 'in' ? 'In' : 'Out'}`];
      if (Math.hypot(handle.x, handle.y) < 0.5) continue;
      const worldHandle = pointToWorld({ x: anchor.x + handle.x, y: anchor.y + handle.y }, pose);
      if (Math.hypot(worldHandle.x - point.x, worldHandle.y - point.y) < threshold) {
        return { mode: `path-handle-${side}`, index };
      }
    }
  }
  return null;
}

function commitDrawnObject(type, start, end, constrain) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dragged = Math.hypot(dx, dy) > 4 * stageUnitsPerCssPixel(elements.canvas);
  if (Object.hasOwn(controlDefinitions, type)) {
    const { width, height } = controlDefinitions[type];
    createShape('control', { control: type, x: dragged ? (start.x + end.x) / 2 : start.x,
      y: dragged ? (start.y + end.y) / 2 : start.y, width: dragged ? Math.max(8, Math.abs(dx)) : width,
      height: dragged ? Math.max(8, Math.abs(dy)) : height });
    return;
  }
  if (type === 'text') {
    const width = dragged ? Math.max(80, Math.abs(dx)) : 280;
    const height = dragged ? Math.max(36, Math.abs(dy)) : 72;
    createText({ x: dragged ? (start.x + end.x) / 2 : start.x, y: dragged ? (start.y + end.y) / 2 : start.y, width, height });
    return;
  }

  if (type === 'line') {
    const length = dragged ? Math.hypot(dx, dy) : 120;
    const rotation = dragged ? Math.atan2(dy, dx) * 180 / Math.PI : 0;
    createShape(type, {
      x: dragged ? (start.x + end.x) / 2 : start.x,
      y: dragged ? (start.y + end.y) / 2 : start.y,
      width: Math.max(1, length),
      height: 12,
      rotation,
    });
    return;
  }

  let width = dragged ? Math.max(8, Math.abs(dx)) : 120;
  let height = dragged ? Math.max(8, Math.abs(dy)) : 84;
  if (constrain && type === 'ellipse') {
    width = Math.max(width, height);
    height = width;
  }
  createShape(type, {
    x: dragged ? (start.x + end.x) / 2 : start.x,
    y: dragged ? (start.y + end.y) / 2 : start.y,
    width,
    height,
  });
}

function runButtonAction(entry) {
  if (!isInteractivePreview() || sceneTransition.active) return;
  const { element, timeline: scene, scope, frame } = entry;
  const action = element.buttonAction;
  if (!scene || !action) return;
  const check = validateButtonAction(action, scene, project);
  if (!check.valid) {
    showStatus(check.message, true);
    return;
  }

  if (scope.length && ['gotoFrame', 'play', 'stop'].includes(action.type)) {
    const play = action.type === 'play' || (action.type === 'gotoFrame' && (playing || action.play));
    if (action.type === 'gotoFrame') {
      eventDispatcher.reenter(scope);
      previewAudio.reset(scope);
    }
    updateClock(entry, action.type === 'gotoFrame' ? action.target : frame, play);
    if (play && !playing) playFrom(playhead);
    else {
      renderCanvas();
      dispatchFrameEvents();
    }
    return;
  }
  if (action.type === 'gotoScene') {
    const targetScene = project.scenes.find(item => item.id === action.target);
    previewNavigation(targetScene);
    showStatus(`Switched to ${targetScene.name}`);
    if (playing || action.play) playFrom(playhead);
    else setFrame(playhead);
  } else if (action.type === 'gotoFrame') {
    previewAudio.reset();
    eventDispatcher.reenter([]);
    showStatus(`Jumped to frame ${action.target}`);
    if (playing || action.play) playFrom(action.target);
    else setFrame(action.target);
  } else if (action.type === 'play') {
    if (!playing) startPlayback();
  } else if (action.type === 'stop') {
    if (playing) stopPlayback(false);
  } else if (action.type === 'editInput') {
    const field = scene.elements.find(item => item.id === action.target);
    try {
      canvasRenderer.editInput({ ...action, target: scopedId(scope, field.id) }, poseAt(field, frame).text);
      renderCanvas();
    } catch (error) {
      showStatus(error.message, true);
    }
  } else if (action.type === 'toggleVisibility') {
    const id = scopedId(scope, action.target);
    if (previewHiddenIds.has(id)) previewHiddenIds.delete(id);
    else previewHiddenIds.add(id);
    renderCanvas();
    dispatchFrameEvents();
  }
}

function elementAt(scene, point) {
  const current = selectedElement();
  if (current && canvasRenderer.hitSelectedMask(current.id, point)) return current;
  return orderedSceneElements(scene, { includeHidden: false, frame: playhead }).reverse()
    .find(item => canvasRenderer.hitTestElement(item.id, point));
}

function beginSelectionTransform(scene, mode, point, pointerId) {
  const members = selectedMembers(scene);
  if (members.some(item => isElementLocked(scene, item))) return;
  const center = selectionBounds(scene, members, playhead);
  if (!center) return;
  dragState = { mode: 'selection', transform: mode, start: point, center, sources: groupTransformSources(members) };
  elements.canvas.setPointerCapture(pointerId);
}

elements.stageMat.addEventListener('pointerdown', event => {
  if (isInteractivePreview() || event.target !== elements.canvas) return;
  const point = pointerToStage(event);
  if (event.button !== 0 || !event.isPrimary) return;
  elements.canvas.focus({ preventScroll: true });
  if (editingTextElementId) closeTextEditor(true);
  const scene = activeScene();
  if (event.shiftKey && activeTool === 'select') {
    const hit = elementAt(scene, point);
    if (hit) selectObjects(groupMembers(scene, hit), true);
    renderAll();
    return;
  }
  if (selectedElementIds.length > 1 && ['select', 'scale', 'rotate'].includes(activeTool)) {
    const bounds = selectionBounds(scene, selectedMembers(scene), playhead);
    if (bounds) {
      const rotate = isRotationHandleHit(bounds, point);
      if (rotate || findScaleHandle(bounds, point)) {
        beginSelectionTransform(scene, rotate ? 'rotate' : 'scale', point, event.pointerId);
        return;
      }
    }
  }
  const selected = selectedElement();
  const current = selected && visibleAt(selected, playhead) && findElementLayer(scene, selected)?.visible !== false ? selected : null;
  if (activeTool === 'pen' && current?.type === 'path') {
    const pathHandle = findPathHandle(current, point);
    if (pathHandle) {
      if (isElementLocked(scene, current)) {
        showStatus('Unlock the layer to edit this path', true);
        return;
      }
      dragState = { ...pathHandle, elementId: current.id, start: point };
      elements.canvas.setPointerCapture(event.pointerId);
      return;
    }
  }
  if (!['select', 'scale', 'rotate', 'eyedropper', 'bucket', 'ink', 'gradientTransform'].includes(activeTool)) {
    const layer = activeLayer();
    if (layer.locked || !layer.visible) {
      showStatus(`${layer.locked ? 'Unlock' : 'Show'} ${layer.name} before drawing on it`, true);
      return;
    }
  }
  if (Object.hasOwn(paintHints, activeTool)) {
    const size = paintSize.valueAsNumber;
    if (['pencil', 'brush', 'eraser', 'ink'].includes(activeTool) && (!paintSize.validity.valid || !Number.isFinite(size))) {
      paintSize.reportValidity();
      return;
    }
    if (['pencil', 'brush', 'eraser'].includes(activeTool)) {
      dragState = { mode: 'paint', type: activeTool, pointerId: event.pointerId, points: [point], size, color: paintColor.value };
    } else {
      const target = elementAt(scene, point);
      if (activeTool === 'eyedropper') {
        const pose = target && poseAt(target, playhead);
        if (isVector(target) && !target.bitmapFill) {
          const stroke = event.shiftKey || !hasVectorFill(target);
          paintColor.value = stroke ? pose.stroke : pose.fill;
          sampledGradient = stroke ? null : structuredClone(pose.gradient ?? null);
          if (stroke) paintSize.value = Math.max(1, pose.strokeWidth);
          activeTool = stroke ? 'ink' : 'bucket';
        } else {
          const rgb = elements.canvas.getContext('2d').getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data;
          paintColor.value = '#' + Array.from(rgb.slice(0, 3), channel => channel.toString(16).padStart(2, '0')).join('');
          sampledGradient = null;
          activeTool = 'bucket';
        }
        renderAll();
        return;
      }
      if (!target && activeTool === 'bucket') {
        const layer = activeLayer();
        if (!layer || layer.locked || !layer.visible) return showStatus('Choose an unlocked, visible layer.');
        const [main, ...subpaths] = fillEnclosedArea(scene, layer, playhead, point);
        if (!main) return showStatus('Click inside an area enclosed by strokes on the active layer.');
        pendingPath = { kind: 'bucket', points: main, subpaths, color: paintColor.value, gradient: sampledGradient };
        finishPendingPath(true);
        return;
      }
      if (!isVector(target) || isElementLocked(scene, target)) return showStatus('Choose vector artwork on an unlocked layer.');
      if (activeTool === 'ink') {
        updatePoseProperty(target, 'stroke', paintColor.value);
        updatePoseProperty(target, 'strokeWidth', size);
      } else if (!hasVectorFill(target) || target.bitmapFill) {
        return showStatus('Choose a closed shape with a solid or gradient fill.');
      } else if (activeTool === 'bucket') {
        updatePoseProperty(target, 'fill', paintColor.value);
        updatePoseProperty(target, 'gradient', structuredClone(sampledGradient));
      } else {
        if (!poseAt(target, playhead).gradient) return showStatus('Choose a shape with a gradient fill.');
        dragState = { mode: 'paint', type: activeTool, pointerId: event.pointerId, points: [point], target, translate: event.shiftKey };
      }
      selectObjects([target], false);
    }
    if (dragState) elements.canvas.setPointerCapture(event.pointerId);
    renderAll();
    return;
  }
  if (activeTool === 'pen' || activeTool === 'polygon') {
    if (!pendingPath) pendingPath = { kind: activeTool, points: [], pointerId: null, dragOrigin: null, cursor: point };
    const first = pendingPath.points[0];
    if (
      pendingPath.points.length >= 3 &&
      first &&
      Math.hypot(first.x - point.x, first.y - point.y) < 12 * stageUnitsPerCssPixel(elements.canvas)
    ) {
      finishPendingPath(true);
      return;
    }
    const anchor = { ...point, handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } };
    pendingPath.points.push(anchor);
    if (pendingPath.kind === 'pen') {
      pendingPath.pointerId = event.pointerId;
      pendingPath.dragOrigin = point;
      elements.canvas.setPointerCapture(event.pointerId);
    }
    selectedElementIds = [];
    renderAll();
    return;
  }

  if (current && ['select', 'scale', 'rotate'].includes(activeTool) && isRotationHandleHit(poseAt(current, playhead), point)) {
    if (isElementLocked(scene, current)) {
      showStatus('Unlock the layer to transform this element', true);
      return;
    }
    const pose = poseAt(current, playhead);
    dragState = {
      mode: 'rotate',
      start: point,
      elementId: current.id,
      startPose: pose,
      startAngle: Math.atan2(point.y - pose.y, point.x - pose.x),
    };
    elements.canvas.setPointerCapture(event.pointerId);
    return;
  }
  if (current && ['select', 'scale', 'rotate'].includes(activeTool)) {
    const handle = findScaleHandle(poseAt(current, playhead), point);
    if (handle) {
      if (isElementLocked(scene, current)) {
        showStatus('Unlock the layer to transform this element', true);
        return;
      }
      dragState = { mode: 'scale', start: point, elementId: current.id, startPose: poseAt(current, playhead), handle };
      elements.canvas.setPointerCapture(event.pointerId);
      return;
    }
  }

  if (Object.hasOwn(controlDefinitions, activeTool) || ['rectangle', 'roundedRectangle', 'ellipse', 'circle', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'line', 'curve', 'text'].includes(activeTool)) {
    dragState = { mode: 'draw', type: activeTool, start: point, current: point };
    elements.canvas.setPointerCapture(event.pointerId);
    renderCanvas();
    return;
  }

  const hit = elementAt(scene, point);
  if (!hit) selectedElementIds = [];
  else if (!selectedElementIds.includes(hit.id) || selectedElementIds.length === 1) selectObjects(groupMembers(scene, hit), false);
  if (hit && selectedElementIds.length > 1) {
    if (activeTool === 'select') beginSelectionTransform(scene, 'move', point, event.pointerId);
    renderAll();
    return;
  }
  if (hit && activeTool === 'select') {
    if (isElementLocked(scene, hit)) {
      dragState = null;
      showStatus('Selected element is on a locked layer');
    } else {
      const pose = poseAt(hit, playhead);
      dragState = {
        mode: 'move',
        start: point,
        elementId: hit.id,
        offsetX: point.x - pose.x,
        offsetY: point.y - pose.y,
      };
      elements.canvas.setPointerCapture(event.pointerId);
    }
  } else {
    dragState = null;
  }
  renderAll();
});

elements.stageMat.addEventListener('pointermove', event => {
  if (isInteractivePreview() || event.target !== elements.canvas) return;
  if (pendingPath?.pointerId === event.pointerId) {
    const point = pointerToStage(event);
    pendingPath.cursor = point;
    const anchor = pendingPath.points[pendingPath.points.length - 1];
    const dx = point.x - pendingPath.dragOrigin.x;
    const dy = point.y - pendingPath.dragOrigin.y;
    if (Math.hypot(dx, dy) > 3 * stageUnitsPerCssPixel(elements.canvas)) {
      anchor.handleOut = { x: dx, y: dy };
      anchor.handleIn = { x: -dx, y: -dy };
    }
    renderCanvas();
    return;
  }
  if (pendingPath && pendingPath.pointerId === null) {
    pendingPath.cursor = pointerToStage(event);
    renderCanvas();
  }
  const point = pointerToStage(event);
  if (!dragState) {
    if (['select', 'scale', 'rotate'].includes(activeTool)) updateSelectionCursor(point);
    return;
  }
  if (dragState.mode === 'paint') {
    if (event.pointerId !== dragState.pointerId) return;
    const last = dragState.points.at(-1);
    if (Math.hypot(point.x - last.x, point.y - last.y) >= .5 * stageUnitsPerCssPixel(elements.canvas)) {
      dragState.points.push(point);
      renderCanvas();
    }
    return;
  }
  if (dragState.mode === 'draw') {
    dragState.current = point;
    renderCanvas();
    return;
  }
  if (!dragState.moved) {
    const distance = Math.hypot(point.x - dragState.start.x, point.y - dragState.start.y);
    if (distance < 2 * stageUnitsPerCssPixel(elements.canvas)) return;
    dragState.moved = true;
  }
  if (dragState.mode === 'selection') {
    const { sources, start, center, transform } = dragState;
    const offset = { x: 0, y: 0 };
    let scale = 1, angle = 0;
    if (transform === 'move') {
      offset.x = Math.round(point.x - start.x);
      offset.y = Math.round(point.y - start.y);
    } else if (transform === 'scale') {
      const radius = Math.hypot(start.x - center.x, start.y - center.y);
      scale = Math.hypot(point.x - center.x, point.y - center.y) / (radius || 1);
    } else {
      angle = Math.atan2(point.y - center.y, point.x - center.x) - Math.atan2(start.y - center.y, start.x - center.x);
    }
    transformMembers(sources, center, offset, scale, angle, workingStage());
    renderCanvas();
    return;
  }
  const element = activeScene()?.elements.find(item => item.id === dragState.elementId);
  if (!element) return;
  if (dragState.mode === 'move') {
    updatePoseProperty(element, 'x', Math.round(point.x - dragState.offsetX));
    updatePoseProperty(element, 'y', Math.round(point.y - dragState.offsetY));
  } else if (dragState.mode === 'scale') {
    const local = pointToLocal(point, dragState.startPose);
    if (dragState.handle.axes.includes('x')) {
      updatePoseProperty(element, 'scaleX', Math.max(0.01, dragState.startPose.scaleX * Math.abs(local.x / dragState.handle.x)));
    }
    if (dragState.handle.axes.includes('y')) {
      updatePoseProperty(element, 'scaleY', Math.max(0.01, dragState.startPose.scaleY * Math.abs(local.y / dragState.handle.y)));
    }
  } else if (dragState.mode === 'rotate') {
    const angle = Math.atan2(point.y - dragState.startPose.y, point.x - dragState.startPose.x);
    const delta = angle - dragState.startAngle;
    updatePoseProperty(element, 'rotation', dragState.startPose.rotation + (delta * 180) / Math.PI);
  } else if (dragState.mode === 'path-anchor' || dragState.mode.startsWith('path-handle-')) {
    const local = pointToLocal(point, poseAt(element, playhead));
    const key = ensureKeyframe(element, playhead);
    key.points ??= structuredClone(element.points);
    const anchor = key.points[dragState.index];
    if (dragState.mode === 'path-anchor') {
      anchor.x = local.x;
      anchor.y = local.y;
    } else {
      const handle = { x: local.x - anchor.x, y: local.y - anchor.y };
      if (dragState.mode === 'path-handle-in') {
        anchor.handleIn = handle;
        anchor.handleOut = { x: -handle.x, y: -handle.y };
      } else {
        anchor.handleOut = handle;
        anchor.handleIn = { x: -handle.x, y: -handle.y };
      }
    }
  }
  renderCanvas();
  renderInspector();
});

function endDrag(event, cancelled = false) {
  if (isInteractivePreview()) return;
  if (pendingPath?.pointerId === event.pointerId) {
    pendingPath.pointerId = null;
    pendingPath.dragOrigin = null;
    if (elements.canvas.hasPointerCapture(event.pointerId)) {
      elements.canvas.releasePointerCapture(event.pointerId);
    }
    return;
  }
  if (!dragState) return;
  if (dragState.mode === 'paint' && event.pointerId !== dragState.pointerId) return;
  const finishedDrag = dragState;
  dragState = null;
  if (cancelled && finishedDrag.mode === 'selection') {
    transformMembers(finishedDrag.sources, finishedDrag.center, { x: 0, y: 0 }, 1, 0, workingStage());
  }
  if (elements.canvas.hasPointerCapture(event.pointerId)) {
    elements.canvas.releasePointerCapture(event.pointerId);
  }
  if (finishedDrag.mode === 'paint' && !cancelled) {
    const { type, points, size, color, target, translate } = finishedDrag;
    const end = pointerToStage(event);
    if (end.x !== points.at(-1).x || end.y !== points.at(-1).y) points.push(end);
    if (type === 'gradientTransform') {
      try {
        const gradient = gradientDrag(target, poseAt(target, playhead), points[0], end, translate);
        if (gradient) updatePoseProperty(target, 'gradient', gradient);
      } catch (error) { showStatus(error.message, true); }
    } else if (type === 'eraser') {
      eraseArtwork(activeScene(), activeLayer(), playhead, points, size, updatePoseProperty);
    } else {
      const [main, ...subpaths] = type === 'brush' ? paintStroke(points, size) : [points.map(anchor)];
      if (main?.length >= (type === 'brush' ? 3 : 2)) {
        pendingPath = { kind: type, points: main, subpaths, size, color };
        finishPendingPath(type === 'brush');
        return;
      }
    }
    renderAll();
    return;
  }
  if (finishedDrag.mode === 'draw' && !cancelled) {
    commitDrawnObject(finishedDrag.type, finishedDrag.start, finishedDrag.current, event.shiftKey);
  } else {
    renderAll();
  }
}
elements.stageMat.addEventListener('pointerup', event => endDrag(event));
elements.stageMat.addEventListener('pointercancel', event => endDrag(event, true));
elements.canvas.addEventListener('dblclick', event => {
  if (isInteractivePreview() || activeTool !== 'select') return;
  const point = pointerToStage(event);
  const scene = activeScene();
  const hit = elementAt(scene, point);
  if (hit?.type === 'text') openTextEditor(hit);
  if (hit?.type === 'symbol') enterSymbol(hit.symbolId);
});

elements.closePath.addEventListener('click', () => finishPendingPath(true));
elements.finishPath.addEventListener('click', () => finishPendingPath(pendingPath?.kind === 'polygon'));
elements.editText.addEventListener('click', () => {
  const element = selectedElement();
  if (element?.type === 'text') openTextEditor(element);
});
elements.textEditInput.addEventListener('input', () => {
  const element = activeScene()?.elements.find(item => item.id === editingTextElementId);
  if (!element) return;
  updatePoseProperty(element, 'text', elements.textEditInput.value);
  renderCanvas();
});
elements.textEditDone.addEventListener('click', () => closeTextEditor(true));
elements.textEditCancel.addEventListener('click', () => closeTextEditor(false));
elements.textEditInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeTextEditor(false);
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    closeTextEditor(true);
  }
});
function closeProjectIoDialog() {
  mediaImportVersion++;
  sampleRequest?.abort();
  if (elements.projectIoDialog.open) elements.projectIoDialog.close();
  elements.projectIoError.hidden = true;
  elements.projectIoError.textContent = '';
}

function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function downloadMovie(format) {
  const button = document.querySelector(`#download-${format}`);
  if (button.disabled) return;
  button.disabled = true;
  const stop = startBusy(`Exporting ${format.toUpperCase()}…`);
  const notice = document.querySelector('#project-io-notice');
  notice.textContent = '';
  elements.projectIoError.hidden = true;
  document.querySelector('#export-error-script').hidden = true;
  try {
    const name = projectSession.name || 'movie';
    const response = await fetch(`/api/export/${format}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: projectDocument(project), projectId: projectSession.served ? projectSession.id : null, name,
        externalResources: format === 'html' ? document.querySelector('#export-network').value : undefined }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw movieBuildError(response, body);
    }
    let blob, filename, version, report;
    if (format === 'html') {
      blob = await response.blob();
      const encoded = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      filename = encoded ? decodeURIComponent(encoded) : 'movie.html';
      const notes = JSON.parse(decodeURIComponent(response.headers.get('X-Swoof-Notes') ?? '[]'));
      notice.textContent = notes.join('. ');
    } else {
      const body = await response.json();
      const bytes = Uint8Array.from(atob(body.swf), char => char.charCodeAt(0));
      blob = new Blob([bytes], { type: 'application/x-shockwave-flash' });
      filename = body.name;
      version = body.version;
      report = body.report;
    }
    downloadFile(blob, filename);
    showStatus(`Exported ${filename}${version ? ` (SWF ${version})` : ''}`);
    if (report?.entries?.length) {
      elements.projectIoDialog.close();
      projectsUi.showReport(report);
    }
  } catch (error) {
    elements.projectIoError.textContent = `Could not export ${format.toUpperCase()}: ${error.message}`;
    elements.projectIoError.hidden = false;
    showScriptErrorLink('#export-error-script', error.diagnostic);
  } finally {
    stop();
    button.disabled = false;
  }
}
for (const format of ['swf', 'html']) {
  document.querySelector(`#download-${format}`).addEventListener('click', () => downloadMovie(format));
}

let exportJsonRequest;
let compactExportJson = false;

function exportJsonText() {
  if (elements.projectIoTextarea.value) return Promise.resolve(elements.projectIoTextarea.value);
  const indent = compactExportJson ? 0 : 2;
  return exportJsonRequest ??= projectSession.exportDocument().then(doc => JSON.stringify(doc, null, indent));
}

function showExportJsonError(error) {
  exportJsonRequest = undefined;
  elements.projectIoError.textContent = `Could not export project JSON: ${error.message}`;
  elements.projectIoError.hidden = false;
}

function openProjectIoDialog(mode) {
  if (sceneTransition.active) leavePreview();
  mediaImportVersion++;
  sampleRequest?.abort();
  if (playing) stopPlayback();
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
  elements.projectIoError.hidden = true;
  elements.projectIoError.textContent = '';
  document.querySelector('#export-error-script').hidden = true;
  document.querySelector('#project-io-notice').replaceChildren();

  const isExport = mode === 'export';
  const isExamples = mode === 'examples';
  elements.projectIoDialog.dataset.mode = mode;
  elements.projectIoTitle.textContent = isExamples ? 'Open an example' : isExport ? 'Export project' : 'Import project';
  elements.projectIoDescription.textContent = isExport
    ? 'Download your project or copy its JSON.'
    : isExamples ? 'Choose an editable project to open in Studio.' : 'Open a project file or paste its JSON.';
  elements.projectIoExamples.hidden = isExport;
  // A game can contain hundreds of megabytes of formatted JSON. The HTML and
  // SWF buttons need neither the text layout nor a second embedded media copy.
  const mediaLength = isExport ? project.assets.reduce((total, asset) => total + (asset.data?.length ?? asset.bytes ?? 0), 0) : 0;
  compactExportJson = isExport && projectSession.savedDocumentLength + mediaLength > 1024 * 1024;
  exportJsonRequest = undefined;
  elements.projectIoTextarea.hidden = isExamples || compactExportJson;
  elements.projectIoTextarea.readOnly = isExport;
  elements.projectIoTextarea.placeholder = isExport
    ? ''
    : '{"format":"swoof-studio","version":1,"stage":{...},"scenes":[...]}';
  elements.projectIoTextarea.value = '';
  if (isExport && !compactExportJson && project.assets.every(asset => asset.data !== undefined)) {
    elements.projectIoTextarea.value = serializeProject(project);
  } else if (isExport && !compactExportJson) {
    elements.projectIoTextarea.placeholder = 'Embedding media…';
    const version = mediaImportVersion;
    exportJsonText().then(json => {
      if (version !== mediaImportVersion || !elements.projectIoDialog.open) return;
      elements.projectIoTextarea.value = json;
      elements.projectIoTextarea.select();
    }, error => {
      if (version === mediaImportVersion && elements.projectIoDialog.open) showExportJsonError(error);
    });
  }
  document.querySelector('#export-network-field').hidden = !isExport;
  if (isExport) document.querySelector('#export-network').value = document.querySelector('#preview-network').value;
  elements.projectIoCopy.hidden = !isExport;
  document.querySelector('#download-swf').hidden = !isExport;
  document.querySelector('#download-html').hidden = !isExport;
  elements.projectIoSubmit.hidden = isExport || isExamples;
  elements.projectIoCancel.hidden = isExport || isExamples;
  elements.projectIoDialog.showModal();
  if (isExamples) elements.projectIoExamples.querySelector('button')?.focus();
  else if (compactExportJson) document.querySelector('#download-project').focus();
  else elements.projectIoTextarea.focus();
  if (isExport && !compactExportJson) elements.projectIoTextarea.select();
}

async function copyExportedProject() {
  const version = mediaImportVersion;
  let json;
  try { json = await exportJsonText(); }
  catch (error) { if (version === mediaImportVersion) showExportJsonError(error); return; }
  if (version !== mediaImportVersion || !elements.projectIoDialog.open) return;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
    await navigator.clipboard.writeText(json);
    document.querySelector('#project-io-notice').textContent = 'Animation JSON copied';
  } catch {
    elements.projectIoTextarea.hidden = false;
    elements.projectIoTextarea.value = json;
    elements.projectIoTextarea.focus();
    elements.projectIoTextarea.select();
    document.querySelector('#project-io-notice').textContent = 'Press Cmd/Ctrl+C to copy the selected JSON';
  }
}

document.querySelector('#download-project').addEventListener('click', async () => {
  const version = mediaImportVersion;
  try {
    const json = await exportJsonText();
    if (version === mediaImportVersion && elements.projectIoDialog.open) downloadFile(new Blob([json], { type: 'application/json' }), 'swoof-project.json');
  } catch (error) {
    if (version === mediaImportVersion) showExportJsonError(error);
  }
});
elements.projectIoDialog.addEventListener('close', () => {
  if (!elements.projectIoDialog.open) {
    exportJsonRequest = undefined;
    elements.projectIoTextarea.value = '';
  }
});

let mediaImportVersion = 0;
function confirmDiscard() {
  projectSession.check();
  return !projectSession.dirty ||
    window.confirm(`Discard unsaved changes to ${projectSession.served ? projectSession.name : 'this project'}?`);
}

async function importProjectFromDialog(name) {
  const version = ++mediaImportVersion;
  try {
    const imported = parseProjectJson(elements.projectIoTextarea.value);
    if (!confirmDiscard()) return;
    if (imported.assets?.length) {
      await Promise.all(imported.assets.map(decodeAsset));
      if (version !== mediaImportVersion || !elements.projectIoDialog.open) return;
    }
    closeProjectIoDialog();
    applyProjectDocument(imported);
    projectSession.detach(JSON.parse(serializeProject(project, 0)));
    projectsUi.resetReports();
    showStatus(name ? `Opened ${name}` : `Imported ${project.scenes.length} scene${project.scenes.length === 1 ? '' : 's'}`);
  } catch (error) {
    if (version !== mediaImportVersion || !elements.projectIoDialog.open) return;
    elements.projectIoError.textContent = error.message;
    elements.projectIoError.hidden = false;
  }
}

/** Replace the open document with a validated project whose media is already decoded. */
function applyProjectDocument(imported) {
    clearPreviewState();
    playing = false;
    schedulePlayback();
    project.assets = imported.assets ?? [];
    project.stage = imported.stage;
    project.scenes = imported.scenes;
    project.symbols = imported.symbols ?? [];
    project.scripts = imported.scripts ?? [];
    returnViews = [];
    idSequence = nextIdSequenceForProject(project);
    selectedSceneId = project.scenes[0].id;
    selectedLayerId = orderedSceneLayers(project.scenes[0]).at(-1)?.id ?? null;
    pendingLayerDeleteId = null;
    editingLayerId = null;
    selectedElementIds = [];
    playhead = project.scenes[0].startFrame ?? 1;
    activeTool = 'select';
    dragState = null;
    pendingPath = null;
    history.reset();
    renderAll();
}

function prepareForDialog() {
  if (sceneTransition.active) leavePreview();
  if (playing) stopPlayback();
  if (editingTextElementId) closeTextEditor(true);
  if (pendingPath) cancelPendingPath();
}

const projectsUi = createProjectsUi({
  session: projectSession,
  app: {
    getDocument: () => JSON.parse(serializeProject(project, 0)),
    report: showStatus,
    confirmDiscard,
    beforeDialog: prepareForDialog,
    async applyDocument(imported) {
      if (imported.assets?.length) await Promise.all(imported.assets.map(decodeAsset));
      applyProjectDocument(imported);
    },
    async mergeLibrary({ symbols, assets, scripts = [] }) {
      const current = JSON.parse(serializeProject(project, 0));
      const merged = parseProjectJson(JSON.stringify({
        ...current,
        symbols: [...current.symbols ?? [], ...symbols],
        assets: [...current.assets ?? [], ...assets],
        scripts: [...current.scripts ?? [], ...scripts],
      }));
      const added = merged.assets?.slice(project.assets?.length ?? 0) ?? [];
      await Promise.all(added.map(decodeAsset));
      (project.assets ??= []).push(...added);
      (project.symbols ??= []).push(...merged.symbols.slice(project.symbols.length));
      if (merged.scripts?.length) project.scripts = merged.scripts;
      idSequence = Math.max(idSequence, nextIdSequenceForProject(project));
      preferredSymbol = project.symbols.at(-1)?.id;
      renderAll();
    },
  },
});

function inspectorTrigger() {
  const trigger = elements.buttonTrigger.value;
  if (isKeyTrigger(trigger)) return { trigger, key: elements.buttonKey.value };
  if (trigger === 'swipe') return { trigger, direction: elements.buttonSwipe.value };
  return { trigger };
}

function updateElementButtonFromInspector() {
  const element = selectedElement();
  const scene = activeScene();
  if (!element || !scene) return;
  if (!elements.elementIsButton.checked) {
    element.buttonAction = null;
    renderAll();
    return;
  }
  const type = elements.buttonActionType.value;
  let target = null;
  if (type === 'gotoScene') {
    target = elements.buttonTargetScene.value || '';
  } else if (type === 'toggleVisibility' || type === 'editInput') {
    target = elements.buttonTargetElement.value || '';
  } else if (type === 'gotoFrame') {
    const raw = Number(elements.buttonTargetFrame.value);
    target = Number.isInteger(raw) ? raw : null;
  }
  const action = type === 'script' ? { ...inspectorTrigger(), type, script: element.buttonAction.script }
    : { ...inspectorTrigger(), type, target };
  if (['gotoScene', 'gotoFrame'].includes(type) && elements.jumpPlay.checked) action.play = true;
  if (type === 'editInput') {
    action.operation = elements.inputOperation.value;
    if (action.operation === 'insert') action.value = elements.insertValue.value;
  }
  element.buttonAction = action;
  renderAll();
}

document.querySelector('#add-scene').addEventListener('click', addScene);
elements.addLayer.addEventListener('click', () => {
  const scene = activeScene();
  if (!scene || isInteractivePreview()) return;
  const layer = addLayerToScene(scene, makeId('layer'));
  selectedLayerId = layer.id;
  selectedElementIds = [];
  pendingLayerDeleteId = null;
  renderAll();
  showStatus(`${layer.name} added`);
});
elements.layerDeleteMove.addEventListener('click', () => {
  const scene = activeScene();
  if (!scene || !pendingLayerDeleteId) return;
  try {
    const targetId = elements.layerDeleteTarget.value;
    removeSceneLayer(scene, pendingLayerDeleteId, { moveToLayerId: targetId });
    if (selectedLayerId === pendingLayerDeleteId) selectedLayerId = targetId;
    pendingLayerDeleteId = null;
    renderAll();
    elements.layerList.querySelector('.is-active .layer-select-btn')?.focus();
    showStatus('Elements moved and layer deleted');
  } catch (error) {
    showStatus(error.message, true);
  }
});
elements.layerDeleteAll.addEventListener('click', () => {
  const scene = activeScene();
  if (!scene || !pendingLayerDeleteId) return;
  try {
    const deletedId = pendingLayerDeleteId;
    const removed = scene.elements.filter(item => item.layerId === deletedId);
    removeSceneLayer(scene, deletedId, 'delete');
    selectedElementIds = selectedMembers(scene).map(item => item.id);
    if (selectedLayerId === deletedId) {
      selectedLayerId = orderedSceneLayers(scene).at(-1)?.id ?? null;
    }
    pendingLayerDeleteId = null;
    renderAll();
    elements.layerList.querySelector('.is-active .layer-select-btn')?.focus();
    reportObjectEdit('Layer and its elements deleted', removed);
  } catch (error) {
    showStatus(error.message, true);
  }
});
elements.layerDeleteCancel.addEventListener('click', () => {
  const row = [...elements.layerList.children].find(entry => entry.dataset.id === pendingLayerDeleteId);
  pendingLayerDeleteId = null;
  renderLayerDeletePrompt(activeScene());
  row?.querySelector('.layer-select-btn')?.focus();
});
document.querySelector('#bitmap-fit').addEventListener('change', event => {
  const item = selectedElement();
  if (item?.type !== 'bitmap' || event.target.disabled) return;
  item.fit = event.target.value;
  // A chosen fit replaces an imported source rectangle (the object then shows the whole image).
  delete item.crop;
  renderAll();
});
document.querySelector('#bitmap-crop').addEventListener('change', event => {
  const item = selectedElement(), field = event.target;
  if (item?.type !== 'bitmap' || item.fit !== 'cover' || field.disabled) return;
  if (Number.isFinite(field.valueAsNumber) && field.validity.valid) item[field.id === 'bitmap-crop-x' ? 'cropX' : 'cropY'] = field.valueAsNumber;
  else showStatus('Choose a crop position between 0 and 100 percent', true);
  renderAll();
});
elements.maskSource.addEventListener('change', () => {
  const element = selectedElement();
  const scene = activeScene();
  if (!element || isInteractivePreview() || isElementLocked(scene, element) || elements.maskSource.disabled) return;
  const source = elements.maskSource.value;
  if (!source) delete element.maskId;
  else if (maskCandidates(scene, element).some(item => item.id === source)) element.maskId = source;
  renderAll();
});
elements.elementLayer.addEventListener('change', () => {
  const scene = activeScene();
  const element = selectedElement();
  if (!scene || !element || isInteractivePreview() || isElementLocked(scene, element)) return;
  try {
    moveElementToLayer(scene, element.id, elements.elementLayer.value);
    selectedLayerId = element.layerId;
    renderAll();
    showStatus(`Moved to ${findElementLayer(scene, element)?.name ?? 'layer'}`);
  } catch (error) {
    showStatus(error.message, true);
    renderAll();
  }
});
elements.importProject.addEventListener('click', () => openProjectIoDialog('import'));
document.querySelector('#browse-examples').addEventListener('click', () => openProjectIoDialog('examples'));
elements.exportProject.addEventListener('click', () => openProjectIoDialog('export'));
elements.projectIoClose.addEventListener('click', closeProjectIoDialog);
elements.projectIoCancel.addEventListener('click', closeProjectIoDialog);
elements.projectIoCopy.addEventListener('click', copyExportedProject);
elements.projectIoForm.addEventListener('input', () => sampleRequest?.abort());
elements.projectIoDialog.addEventListener('click', event => {
  if (event.target === elements.projectIoDialog) closeProjectIoDialog();
});
elements.projectIoExamples.addEventListener('click', async event => {
  const button = event.target.closest('[data-example]');
  if (!button) return;
  sampleRequest?.abort();
  const request = new AbortController();
  sampleRequest = request;
  try {
    const response = await fetch(`./examples/${button.dataset.example}`, { signal: request.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.text();
    if (request.signal.aborted || !elements.projectIoDialog.open) return;
    elements.projectIoTextarea.value = json;
    elements.projectIoError.hidden = true;
    elements.projectIoError.textContent = '';
    if (elements.projectIoDialog.dataset.mode === 'examples') importProjectFromDialog(button.textContent.trim());
  } catch (error) {
    if (request.signal.aborted || !elements.projectIoDialog.open) return;
    elements.projectIoError.textContent = `Could not load sample: ${error.message}`;
    elements.projectIoError.hidden = false;
  }
});
elements.projectIoForm.addEventListener('submit', event => {
  event.preventDefault();
  if (elements.projectIoDialog.dataset.mode === 'examples') return;
  if (elements.projectIoTextarea.readOnly) {
    closeProjectIoDialog();
    return;
  }
  importProjectFromDialog();
});
elements.deleteScene.addEventListener('click', deleteScene);
elements.deleteElement.addEventListener('click', removeSelectedElement);
elements.groupObjects.addEventListener('click', () => arrangeObjects('group'));
elements.ungroupObjects.addEventListener('click', () => arrangeObjects('ungroup'));
elements.raiseObjects.addEventListener('click', () => arrangeObjects('forward'));
elements.lowerObjects.addEventListener('click', () => arrangeObjects('backward'));
elements.undo.addEventListener('click', () => moveHistory(-1));
elements.redo.addEventListener('click', () => moveHistory(1));
elements.addKeyframe.addEventListener('click', () => editFrames('key'));
elements.frameEdit.addEventListener('change', () => {
  const operation = elements.frameEdit.value;
  elements.frameEdit.value = '';
  if (operation) editFrames(operation);
});
elements.previewButton.addEventListener('click', togglePreviewMode);
elements.playButton.addEventListener('click', startPlayback);
elements.stopButton.addEventListener('click', () => stopPlayback(true));
elements.previousFrame.addEventListener('click', () => scrubFrame(playhead - 1));
elements.nextFrame.addEventListener('click', () => scrubFrame(playhead + 1));
elements.playhead.addEventListener('input', event => scrubFrame(Number(event.currentTarget.value)));
elements.tweenEasing.addEventListener('change', updateTweenEasing);
elements.toolButtons.forEach(button => {
  button.addEventListener('click', () => {
    const nextTool = button.dataset.tool;
    if (editingTextElementId) closeTextEditor(true);
    if (pendingPath && nextTool !== activeTool) {
      const minimum = pendingPath.kind === 'polygon' ? 3 : 2;
      if (pendingPath.points.length < minimum) {
        showStatus(`Add ${minimum - pendingPath.points.length} more point${minimum - pendingPath.points.length === 1 ? '' : 's'} or press Escape to cancel`, true);
        return;
      }
      finishPendingPath(pendingPath.kind === 'polygon');
    }
    activeTool = nextTool;
    const menu = button.closest('.more-tools');
    if (menu) { menu.querySelector('summary').focus(); menu.open = false; }
    showToolHint(activeTool);
    renderAll();
  });
});

document.querySelector('#control-actions').addEventListener('click', () => {
  const source = selectedElement();
  if (source?.type === 'control') openEventEditor(activeScene(), playhead, null, source);
});
document.querySelector('#control-variable').addEventListener('change', event => {
  const source = selectedElement();
  if (source?.type !== 'control' || isInteractivePreview() || isElementLocked(activeScene(), source)) return;
  const variable = event.target.value.trim();
  if (variable) source.variable = variable;
  else delete source.variable;
  renderAll();
});
document.querySelector('#preview-surface').addEventListener('swoof:control', event => {
  if (!isInteractivePreview() || sceneTransition.active) return;
  const { entry, type } = event.detail;
  const handler = entry.timeline.events?.find(item => item.source === entry.element.id && item.trigger === type);
  if (!handler) return;
  for (const action of handler.actions) executeFrameAction(action, entry);
  renderAll();
  dispatchFrameEvents();
});

elements.instanceSettings.addEventListener('change', event => {
  const element = selectedElement();
  if (element?.type !== 'symbol' || isInteractivePreview() || isElementLocked(activeScene(), element)) return;
  const field = event.target;
  if (field === elements.instanceMode) {
    if (field.value) element.symbolMode = field.value;
    else delete element.symbolMode;
  } else if (field === elements.instanceFirst) {
    if (!field.validity.valid) showStatus(`Choose a first frame between 1 and ${field.max}`, true);
    else if (field.value) element.firstFrame = field.valueAsNumber;
    else delete element.firstFrame;
  }
  renderAll();
});
elements.elementForm.addEventListener('change', event => {
  if (event.target.dataset.shapeProperty) {
    const input = event.target, element = selectedElement();
    if (element && !input.disabled && input.validity.valid && Number.isFinite(input.valueAsNumber)) {
      updatePoseProperty(element, input.dataset.shapeProperty, input.valueAsNumber);
    }
    renderAll();
    return;
  }

  if (
    (event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLSelectElement ||
    event.target instanceof HTMLTextAreaElement) &&
    event.target.dataset.property
  ) setPoseFromInput(event.target);
});
elements.inputText.addEventListener('change', () => {
  const element = selectedElement();
  if (element?.type !== 'text' || element.buttonAction) return;
  element.inputText = elements.inputText.checked;
  if (element.field?.editable !== undefined) element.field.editable = element.inputText;
  renderAll();
});
document.querySelector('#text-field-settings').addEventListener('change', event => {
  const input = event.target;
  const element = selectedElement();
  if (element?.type !== 'text' || !input.dataset.textField || input.disabled) return;
  if (!input.validity.valid || input.type === 'number' && input.value === '') { renderAll(); return; }
  const name = input.dataset.textField;
  const field = element.field ??= {};
  if (name === 'variable' && !input.value.trim()) delete field.variable;
  else if (input.type === 'checkbox') field[name] = input.checked;
  else field[name] = input.type === 'number' ? input.valueAsNumber : input.value.trim();
  renderAll();
});
elements.elementIsButton.addEventListener('change', () => {
  const element = selectedElement();
  const scene = activeScene();
  if (!element || !scene) return;
  if (elements.elementIsButton.checked) {
    const otherScene = project.scenes.find(item => item.id !== scene.id) ?? scene;
    element.buttonAction = { trigger: 'click', type: 'gotoScene', target: otherScene.id };
  } else {
    element.buttonAction = null;
  }
  renderAll();
});
async function editButtonScript(element) {
  const id = element.buttonAction?.type === 'script' ? element.buttonAction.script : null;
  const trigger = inspectorTrigger();
  const drafts = new Map();
  const changed = await editAttachedScript(scriptEditorContext, drafts, id, `${element.name} ${trigger.trigger}`);
  if (changed) {
    applyScriptDrafts(project, drafts, new Set([changed]));
    element.buttonAction = { ...trigger, type: 'script', script: changed };
  }
  renderAll();
}
document.querySelector('#button-edit-script').onclick = () => editButtonScript(selectedElement());
document.querySelector('#instance-scripts').onclick = () => openHandlers(selectedElement(), 'clip');
elements.buttonActionType.addEventListener('change', () => {
  const element = selectedElement();
  const scene = activeScene();
  if (!element || !scene) return;
  const type = elements.buttonActionType.value;
  if (type === 'script') { editButtonScript(element); return; }
  let target = null;
  if (type === 'gotoScene') target = (project.scenes.find(item => item.id !== scene.id) ?? scene).id;
  else if (type === 'gotoFrame') target = 1;
  else if (type === 'toggleVisibility') target = scene.elements.find(item => item.id !== element.id)?.id ?? '';
  else if (type === 'editInput') target = scene.elements.find(item => item.inputText)?.id ?? '';
  element.buttonAction = { ...inspectorTrigger(), type, target };
  if (type === 'editInput') Object.assign(element.buttonAction, { operation: 'insert', value: '' });
  renderAll();
});
elements.jumpPlay.addEventListener('change', updateElementButtonFromInspector);
elements.inputOperation.addEventListener('change', updateElementButtonFromInspector);
for (const input of [elements.buttonTrigger, elements.buttonKey, elements.buttonSwipe]) {
  input.addEventListener('change', updateElementButtonFromInspector);
}
elements.insertValue.addEventListener('change', updateElementButtonFromInspector);
elements.buttonTargetScene.addEventListener('change', updateElementButtonFromInspector);
elements.buttonTargetFrame.addEventListener('change', updateElementButtonFromInspector);
elements.buttonTargetElement.addEventListener('change', updateElementButtonFromInspector);
elements.elementForm.addEventListener('input', event => {
  if (event.target instanceof HTMLTextAreaElement && event.target.dataset.property === 'text') {
    setPoseFromInput(event.target);
  }
});
elements.elementForm.addEventListener('submit', event => event.preventDefault());
elements.sceneName.addEventListener('change', event => updateSceneProperty(event.currentTarget));
elements.sceneLoop.addEventListener('change', event => updateSceneProperty(event.currentTarget));
elements.sceneDuration.addEventListener('change', event => updateSceneProperty(event.currentTarget));
elements.sceneStartFrame.addEventListener('change', event => updateSceneProperty(event.currentTarget));
for (const input of [elements.stageWidth, elements.stageHeight, elements.stageFps, elements.stageBackground]) {
  input.dataset.stageProperty = {
    'stage-width': 'width',
    'stage-height': 'height',
    'stage-fps': 'frameRate',
    'stage-background': 'background',
  }[input.id];
  input.addEventListener(input.type === 'color' ? 'input' : 'change', event => updateStageProperty(event.currentTarget));
}
function nudgeSelection(x, y) {
  const scene = activeScene();
  const members = selectedMembers(scene);
  if (!members.length || members.some(item => isElementLocked(scene, item))) return;
  const stage = workingStage();
  if (members.length === 1) {
    const element = members[0];
    if (!visibleAt(element, playhead) || findElementLayer(scene, element)?.visible === false) return;
    const pose = poseAt(element, playhead);
    if (Math.abs(pose.x + x) > 4 * stage.width || Math.abs(pose.y + y) > 4 * stage.height) return;
    if (x) updatePoseProperty(element, 'x', pose.x + x);
    if (y) updatePoseProperty(element, 'y', pose.y + y);
  } else {
    transformMembers(groupTransformSources(members), { x: 0, y: 0 }, { x, y }, 1, 0, stage);
  }
  renderAll();
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
  const target = event.target;
  const typing = (target.matches('input, textarea, select') && target !== elements.playhead) || target.isContentEditable;
  if (event.key === 'Escape' && isInteractivePreview()) {
    event.preventDefault();
    leavePreview();
    return;
  }
  if (target.closest('[role="tablist"], [role="separator"]')) return;
  if (event.code === 'Space' && !typing && !target.closest('button, a, summary') &&
      !event.metaKey && !event.ctrlKey && !event.altKey && !dragState && !pendingPath) {
    event.preventDefault();
    if (!event.repeat) startPlayback();
    return;
  }
  if (isInteractivePreview() || dragState || event.altKey) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !event.altKey) {
    event.preventDefault();
    if (!event.repeat) projectsUi.save();
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    const editingValue = target instanceof HTMLTextAreaElement || target?.isContentEditable ||
      (target instanceof HTMLInputElement && ['text', 'number', 'search'].includes(target.type));
    const key = event.key.toLowerCase();
    if (!editingValue && key === 'g') {
      event.preventDefault();
      arrangeObjects(event.shiftKey ? 'ungroup' : 'group');
    }
    if (!editingValue && (key === 'z' || key === 'y')) {
      event.preventDefault();
      moveHistory(key === 'y' || event.shiftKey ? 1 : -1);
    }
    return;
  }
  if (typing) return;
  if (!pendingPath) {
    if (event.key === ',' || event.key === '.') {
      event.preventDefault();
      scrubFrame(playhead + (event.key === ',' ? -1 : 1));
      return;
    }
    if (event.key === 'F6' || event.key === 'F7') {
      event.preventDefault();
      if (!event.repeat) editFrames(event.key === 'F6' ? 'key' : 'blank');
      return;
    }
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (delta && selectedElementIds.length && (target === document.body || target === elements.canvas)) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      nudgeSelection(delta[0] * step, delta[1] * step);
      return;
    }
  }
  if (event.key === 'Escape' && pendingPath) {
    event.preventDefault();
    cancelPendingPath();
    return;
  }
  if (event.key === 'Escape' && (activeTool !== 'select' || selectedElementIds.length)) {
    event.preventDefault();
    if (activeTool === 'select') selectedElementIds = [];
    activeTool = 'select';
    renderAll();
    return;
  }
  if (event.key === 'Enter' && activeTool === 'pen' && pendingPath) {
    event.preventDefault();
    finishPendingPath(false);
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (selectedElementIds.length) {
      event.preventDefault();
      removeSelectedElement();
    }
    return;
  }
  if (pendingPath && event.key === 'Enter') {
    event.preventDefault();
    finishPendingPath(pendingPath.kind === 'polygon');
    return;
  }
  const tool = {
    v: 'select',
    s: 'scale',
    r: 'rotate',
    m: 'rectangle',
    o: 'ellipse',
    g: 'polygon',
    l: 'line',
    p: 'pen',
    t: 'text',
  }[event.key.toLowerCase()];
  if (tool && !event.repeat) {
    if (editingTextElementId) closeTextEditor(true);
    if (pendingPath && tool !== activeTool) {
      const minimum = pendingPath.kind === 'polygon' ? 3 : 2;
      if (pendingPath.points.length < minimum) {
        showStatus(`Add ${minimum - pendingPath.points.length} more point${minimum - pendingPath.points.length === 1 ? '' : 's'} or press Escape to cancel`, true);
        return;
      }
      finishPendingPath(pendingPath.kind === 'polygon');
    }
    activeTool = tool;
    showToolHint(activeTool);
    renderAll();
  }
});

project.scenes.push(makeScene('Scene 1'));
selectedSceneId = project.scenes[0].id;
selectedLayerId = project.scenes[0].layers[0].id;
projectSession.detach(JSON.parse(serializeProject(project, 0)));
renderAll();

window.addEventListener('beforeunload', event => {
  projectSession.check();
  if (!projectSession.dirty) return;
  projectSession.flush({ keepalive: true });
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('pagehide', () => projectSession.flush({ keepalive: true }));

document.addEventListener('visibilitychange', renderCanvas);

new ResizeObserver(() => {
  renderCanvas();
  updateTextEditorPosition();
}).observe(elements.canvas);
