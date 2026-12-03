import { installStageGuides } from './stage-guides.js';

// Workspace preferences are local to the current editor view.
const viewport = document.querySelector('.stage-viewport');
const pasteboard = document.querySelector('.stage-pasteboard');
const mat = document.querySelector('.stage-mat');
const canvas = document.querySelector('#stage');
const zoom = document.querySelector('#stage-zoom');
const dock = document.querySelector('#workspace-dock');
const dockToggle = document.querySelector('#toggle-dock');
const divider = document.querySelector('#timeline-divider');
const center = document.querySelector('.center-panel');
const tabs = [...dock.querySelectorAll('[role=tab]')];
const sceneSwitcher = document.querySelector('#scene-switcher');
const toolMenus = [...document.querySelectorAll('.more-tools')];
const documentProperties = document.querySelector('#document-properties');
const elementForm = document.querySelector('#element-form');

const toolbar = document.querySelector('.toolbar');
const tools = [...toolbar.querySelectorAll('.tool-group button, .more-tools summary')];
function setToolTabStop(active) {
  for (const tool of tools) tool.tabIndex = tool === active ? 0 : -1;
}
setToolTabStop(tools[0]);
toolbar.addEventListener('focusin', event => {
  if (tools.includes(event.target)) setToolTabStop(event.target);
});
toolbar.addEventListener('keydown', event => {
  const enabled = tools.filter(tool => !tool.disabled);
  const index = enabled.indexOf(event.target);
  if (index < 0) return;
  const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: enabled.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  enabled[(next + enabled.length) % enabled.length].focus();
});

function selectTab(tab, focus = false) {
  for (const item of tabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
    document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
  }
  if (focus) tab.focus();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    selectTab(tabs[(next + tabs.length) % tabs.length], true);
  });
}

function setDrawer(open, focus = false) {
  document.body.classList.toggle('dock-open', open);
  dockToggle.setAttribute('aria-expanded', String(open));
  if (focus) (open ? tabs.find(tab => tab.tabIndex === 0) : dockToggle).focus();
}

const compact = matchMedia('(max-width:800px)');
dockToggle.addEventListener('click', () => setDrawer(!document.body.classList.contains('dock-open'), true));
compact.addEventListener('change', () => setDrawer(false));
document.addEventListener('pointerdown', event => {
  if (compact.matches && document.body.classList.contains('dock-open') &&
      !dock.contains(event.target) && !dockToggle.contains(event.target) && !event.target.closest('dialog')) {
    setDrawer(false);
    if (viewport.contains(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  if (!sceneSwitcher.contains(event.target)) sceneSwitcher.open = false;
  for (const menu of toolMenus) if (!menu.contains(event.target)) menu.open = false;
}, true);

sceneSwitcher.addEventListener('click', event => {
  if (!event.target.closest('button')) return;
  sceneSwitcher.open = false;
  if (sceneSwitcher.contains(document.activeElement) || document.activeElement === document.body) {
    sceneSwitcher.querySelector('summary').focus();
  }
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  const popup = [sceneSwitcher, ...toolMenus].find(item => item.open);
  if (popup) {
    popup.open = false;
    popup.querySelector('summary').focus();
    event.stopImmediatePropagation();
  } else if (compact.matches && document.body.classList.contains('dock-open')) {
    setDrawer(false, true);
    event.stopImmediatePropagation();
  }
}, true);

function openDocumentProperties() {
  selectTab(tabs[0]);
  documentProperties.open = true;
  if (compact.matches) setDrawer(true);
}
document.querySelector('#new-symbol').addEventListener('click', openDocumentProperties, true);
document.querySelector('#edit-symbol').addEventListener('click', openDocumentProperties, true);
document.querySelector('#add-scene').addEventListener('click', openDocumentProperties, true);
document.querySelector('#place-symbol').addEventListener('click', () => {
  selectTab(tabs[0]);
  if (compact.matches) setDrawer(false);
});
// File imports use the same validation and undo history as pasted projects.
const projectDialog = document.querySelector('#project-io-dialog');
const projectForm = document.querySelector('#project-io-form');
const projectJson = document.querySelector('#project-io-textarea');
const projectFile = document.querySelector('#project-file');
let fileRequest = 0;
function cancelPendingFile() { fileRequest++; }
for (const opener of document.querySelectorAll('#import-project, #export-project, #browse-examples')) {
  opener.addEventListener('click', cancelPendingFile, true);
}
projectDialog.addEventListener('close', () => { if (!projectDialog.open) cancelPendingFile(); });
projectJson.addEventListener('input', cancelPendingFile);
document.querySelector('#project-io-examples').addEventListener('click', cancelPendingFile);
projectForm.addEventListener('submit', cancelPendingFile, true);
projectFile.addEventListener('change', async () => {
  const request = ++fileRequest;
  const file = projectFile.files[0];
  if (!file) return;
  projectFile.value = '';
  const current = () => request === fileRequest && projectDialog.open && projectDialog.dataset.mode === 'import';
  try {
    const json = await file.text();
    if (!current()) return;
    projectJson.value = json;
    projectForm.requestSubmit();
  } catch (error) {
    if (!current()) return;
    const message = document.querySelector('#project-io-error');
    message.textContent = `Could not open ${file.name}. ${error.message}`;
    message.hidden = false;
  }
});
document.querySelector('#download-project').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([projectJson.value], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'swoof-project.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

let hadSelection;
function syncProperties() {
  const selected = !elementForm.hidden;
  if (selected === hadSelection) return;
  hadSelection = selected;
  documentProperties.open = !selected;
  if (tabs[0].getAttribute('aria-selected') === 'true') document.querySelector('#properties-panel').scrollTop = 0;
}
new MutationObserver(syncProperties).observe(elementForm, { attributeFilter: ['hidden'] });
syncProperties();

const toolHints = {
  select: 'Drag to move. Shift-click to select more.',
  scale: 'Drag a selection handle to resize.',
  rotate: 'Drag the handle above a selection to rotate.',
  pen: 'Click to add points. Drag for curves.',
  polygon: 'Click to place points, then finish or close the path.',
  text: 'Click or drag to create a text box.',
};
function updateToolStatus() {
  const name = canvas.dataset.tool;
  const button = document.querySelector(`button[data-tool="${CSS.escape(name || 'select')}"]`);
  const label = button?.getAttribute('aria-label')?.split(' (')[0] || button?.textContent.trim() || 'Select';
  const preview = !document.querySelector('#preview-badge').hidden;
  document.querySelector('#tool-status').textContent = preview ? 'Interactive preview' : `${label} tool`;
  document.querySelector('#tool-hint').textContent = preview ? 'Press Esc to return to editing.' : (toolHints[name] || 'Click or drag on the stage to draw.');
}
const toolObserver = new MutationObserver(updateToolStatus);
toolObserver.observe(canvas, { attributeFilter: ['data-tool'] });
toolObserver.observe(document.querySelector('#preview-badge'), { attributeFilter: ['hidden'] });
updateToolStatus();

function fitStage() {
  const style = getComputedStyle(pasteboard);
  const horizontal = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const vertical = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const fit = Math.min((viewport.clientWidth - horizontal) / canvas.width, (viewport.clientHeight - vertical) / canvas.height);
  const scale = zoom.value === 'fit' ? Math.max(.01, fit) : Number(zoom.value);
  // Leave room to pan even when a manually zoomed artboard is smaller than the viewport.
  mat.style.margin = zoom.value === 'fit' ? '' : `${viewport.clientHeight}px ${viewport.clientWidth}px`;
  mat.style.width = `${Math.max(1, canvas.width * scale)}px`;
  mat.style.height = `${Math.max(1, canvas.height * scale)}px`;
  // Overlays sized from the stage (preview fields) refit now rather than at the next observer
  // delivery, so a click right after a resize lands on them.
  document.dispatchEvent(new Event('swoof:stage-fit'));
  zoom.options[0].textContent = `Fit · ${Math.round(Math.max(.01, fit) * 100)}%`;
}

installStageGuides(viewport, canvas);

function zoomAround(x, y) {
  const oldMat = mat.getBoundingClientRect();
  const fractionX = (x - oldMat.left) / oldMat.width;
  const fractionY = (y - oldMat.top) / oldMat.height;
  fitStage();
  const newMat = mat.getBoundingClientRect();
  viewport.scrollLeft += newMat.left + fractionX * newMat.width - x;
  viewport.scrollTop += newMat.top + fractionY * newMat.height - y;
}
const presets = [...zoom.options].filter(option => option.value !== 'fit');
const wheelZoom = new Option();
zoom.addEventListener('change', () => {
  if (!wheelZoom.selected) wheelZoom.remove();
  const bounds = viewport.getBoundingClientRect();
  zoomAround(bounds.left + viewport.clientWidth / 2, bounds.top + viewport.clientHeight / 2);
});

mat.addEventListener('wheel', event => {
  if (!event.deltaY || event.defaultPrevented || event.shiftKey || event.metaKey || event.ctrlKey ||
      event.target.closest('textarea, input, select')) return;
  event.preventDefault();
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
    event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
  const current = zoom.value === 'fit' ? mat.getBoundingClientRect().width / canvas.width : Number(zoom.value);
  const factor = Math.exp(-event.deltaY * unit * .002);
  // Fit can already be outside the manual range on unusually small or large screens.
  const next = Math.max(Math.min(current, .1), Math.min(Math.max(current, 8), current * factor));
  if (next === current) return;
  const preset = presets.find(option => Math.abs(Number(option.value) - next) < .000001);
  if (preset) {
    wheelZoom.remove();
    zoom.value = preset.value;
  } else {
    wheelZoom.value = String(next);
    wheelZoom.textContent = `${Math.round(next * 100)}%`;
    if (!wheelZoom.isConnected) zoom.append(wheelZoom);
    wheelZoom.selected = true;
  }
  zoomAround(event.clientX, event.clientY);
}, { passive: false });
new ResizeObserver(fitStage).observe(viewport);
new MutationObserver(fitStage).observe(canvas, { attributeFilter: ['width', 'height'] });
fitStage();

let pan;
viewport.addEventListener('pointerdown', event => {
  if (event.button !== 1) return;
  event.preventDefault();
  event.stopPropagation();
  pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
  viewport.setPointerCapture(event.pointerId);
  viewport.classList.add('is-panning');
}, true);
viewport.addEventListener('pointermove', event => {
  if (event.pointerId !== pan?.id) return;
  viewport.scrollLeft = pan.left + pan.x - event.clientX;
  viewport.scrollTop = pan.top + pan.y - event.clientY;
});
viewport.addEventListener('lostpointercapture', () => {
  pan = null;
  viewport.classList.remove('is-panning');
});
viewport.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); });

function positionMoreTools() {
  for (const tools of toolMenus) {
    if (!tools.open) continue;
    const menu = tools.querySelector('.more-tools-menu');
    const rect = tools.getBoundingClientRect();
    menu.style.left = `${rect.right + 5}px`;
    menu.style.top = `${Math.max(4, Math.min(rect.top, innerHeight - menu.offsetHeight - 5))}px`;
  }
}
for (const menu of toolMenus) menu.addEventListener('toggle', positionMoreTools);
document.querySelector('.toolbar').addEventListener('scroll', positionMoreTools);
window.addEventListener('resize', positionMoreTools);

let resizeOrigin;
let customHeight;
const timeline = document.querySelector('.timeline-panel');
function timelineLimits() {
  const max = Math.max(48, Math.floor(center.clientHeight * .64));
  return { min: Math.min(110, max), max };
}
function setTimelineHeight(height) {
  const { min, max } = timelineLimits();
  customHeight = Math.round(Math.min(max, Math.max(min, height)));
  center.style.setProperty('--dock-height', `${customHeight}px`);
}
function updateDivider() {
  const { min, max } = timelineLimits();
  divider.setAttribute('aria-valuemin', String(min));
  divider.setAttribute('aria-valuemax', String(max));
  divider.setAttribute('aria-valuenow', String(timeline.offsetHeight));
  divider.setAttribute('aria-valuetext', `${timeline.offsetHeight} pixels`);
}
divider.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  divider.focus();
  resizeOrigin = { id: event.pointerId, height: timeline.offsetHeight, y: event.clientY };
  divider.setPointerCapture(event.pointerId);
});
divider.addEventListener('pointermove', event => {
  if (resizeOrigin?.id === event.pointerId) setTimelineHeight(resizeOrigin.height + resizeOrigin.y - event.clientY);
});
divider.addEventListener('lostpointercapture', () => { resizeOrigin = null; });
divider.addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const { min, max } = timelineLimits();
  const heights = { ArrowUp: timeline.offsetHeight + 16, ArrowDown: timeline.offsetHeight - 16, Home: min, End: max };
  setTimelineHeight(heights[event.key]);
});
new ResizeObserver(updateDivider).observe(timeline);
new ResizeObserver(() => { if (customHeight !== undefined) setTimelineHeight(customHeight); }).observe(center);
