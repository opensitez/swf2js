import { maskSources } from './masks.js';
import { findElementLayer, orderedSceneElements } from './model.js';

const LARGE_TIMELINE = 200;
const OVERVIEW_DIAMONDS = 60;
const SVG = 'http://www.w3.org/2000/svg';
const position = (frame, duration) => 100 * (frame - 1) / Math.max(1, duration - 1);

export function createTimeline({ timelineRuler: ruler, timelineLanes: lanes, playhead: slider,
  frameReadout, previousFrame, nextFrame }, { select, seek, editEvent, editClip, clipName, renderLayers }) {
  const panel = ruler.closest('.timeline-panel');
  const scale = panel.querySelector('#timeline-scale');
  const number = panel.querySelector('#frame-number');
  const scrollArea = panel.querySelector('.timeline-track-wrap');
  let duration = 1;
  let locked = false;
  let scrub = null;
  let pendingReveal = 1;
  const playheadMarkers = [ruler, panel.querySelector('.timeline-cursor')].filter(Boolean);
  let revealRequest = 0;

  function drawRuler() {
    const width = ruler.clientWidth;
    if (!width) return;
    const minimum = (duration - 1) * 32 / width;
    panel.style.setProperty('--frame-step', Math.max(1, Math.ceil((duration - 1) * 4 / width)) * 100 / Math.max(1, duration - 1) + '%');
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000].find(n => n >= minimum) ?? duration;
    const frames = [1];
    for (let f = step; f < duration; f += step) {
      if (f > 1 && (f - 1) * width / (duration - 1) >= 22) frames.push(f);
    }
    if (duration > 1) {
      if (frames.length > 1 && (duration - frames.at(-1)) * width / (duration - 1) < 24) frames.pop();
      frames.push(duration);
    }
    ruler.replaceChildren(...frames.map(frame => {
      const tick = document.createElement('span');
      tick.textContent = String(frame);
      tick.style.left = position(frame, duration) + '%';
      return tick;
    }));
  }
  function setScale() {
    // Only the frame area expands. The label column keeps its docked width.
    const labelWidth = ruler.offsetParent ? ruler.offsetLeft : 0;
    const px = Number(scale?.value);
    panel.style.setProperty('--timeline-content-width', px > 0
      ? (Math.max(1, duration - 1) * px + labelWidth + 1) + 'px' : '100%');
    drawRuler();
  }
  scale?.addEventListener('change', setScale);
  new ResizeObserver(drawRuler).observe(ruler);

  function readout(frame) {
    slider.value = String(frame);
    slider.setAttribute('aria-valuetext', `Frame ${frame} of ${duration}`);
    number.value = String(frame);
    number.max = String(duration);
    number.disabled = locked;
    frameReadout.textContent = '/ ' + duration;
    // During playback, keep the playhead in view. Reading scroll geometry right after the style
    // writes above would force a layout every frame, so read it at the start of the next frame.
    if (locked) {
      pendingReveal = frame;
      if (!revealRequest) {
        revealRequest = requestAnimationFrame(() => {
          revealRequest = 0;
          if (locked) revealFrame(pendingReveal);
        });
      }
    }
    previousFrame.disabled = locked || frame <= 1;
    nextFrame.disabled = locked || frame >= duration;
    // Set on the two playhead markers only: a custom property on the panel restyles every lane
    // under it, which is thousands of nodes in a large imported movie.
    const at = position(frame, duration) + '%';
    for (const marker of playheadMarkers) if (marker.style.getPropertyValue('--playhead-position') !== at) marker.style.setProperty('--playhead-position', at);
  }

  function revealFrame(frame) {
    if (scrollArea.scrollWidth <= scrollArea.clientWidth) return;
    const positionInView = ruler.clientWidth * position(frame, duration) / 100 - scrollArea.scrollLeft;
    const visible = scrollArea.clientWidth - ruler.offsetLeft;
    if (positionInView < 0 || positionInView > visible - 1) {
      scrollArea.scrollLeft += positionInView - visible / 2;
    }
  }
  number.addEventListener('change', () => {
    const requested = number.valueAsNumber;
    if (Number.isInteger(requested)) {
      seek(Math.max(1, Math.min(duration, requested)));
      revealFrame(Number(slider.value));
    }
    number.value = slider.value;
  });
  number.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      number.blur();
      slider.focus({ preventScroll:true });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      number.value = slider.value;
      slider.focus({ preventScroll:true });
    }
  });

  function atPointer(x) {
    const { left, width } = scrub.bounds;
    return Math.max(1, Math.min(duration, Math.round(1 + (x - left) * (duration - 1) / Math.max(1, width))));
  }
  // Capture on the persistent panel. Selecting a track can redraw its DOM.
  panel.addEventListener('pointerdown', event => {
    if (locked || event.button !== 0 || !event.isPrimary) return;
    const track = event.target.closest('.timeline-lane-track, .layer-overview');
    if (!track && !ruler.contains(event.target)) return;
    const bounds = (track ?? ruler).getBoundingClientRect();
    scrub = { bounds, id: event.pointerId };
    panel.setPointerCapture(event.pointerId);
    const marker = event.target.closest('.keyframe-marker');
    const frame = marker ? Number(marker.dataset.frame) : atPointer(event.clientX);
    const lane = track?.closest('.timeline-lane');
    if (lane) select(lane.dataset.elementId, frame);
    else seek(frame);
    // Keep arrow keys on the accessible range after a pointer scrub.
    slider.focus({ preventScroll: true });
    event.preventDefault();
  });
  panel.addEventListener('pointermove', event => {
    if (event.pointerId === scrub?.id) seek(atPointer(event.clientX));
  });
  panel.addEventListener('lostpointercapture', event => {
    if (event.pointerId === scrub?.id) scrub = null;
  });
  lanes.addEventListener('click', event => {
    if (locked) return;
    const button = event.target.closest('button');
    if (!button?.closest('.timeline-lane')) return;
    if (button.closest('.audio-lane')) {
      seek(Number(button.dataset.frame));
      editClip(button.closest('.audio-lane').dataset.clipId);
      return;
    }
    if (button.closest('.event-lane')) {
      const at = Number(button.dataset.frame ?? slider.value);
      seek(at);
      editEvent(at, button.dataset.trigger);
      return;
    }
    select(button.closest('.timeline-lane').dataset.elementId,
      button.dataset.frame ? Number(button.dataset.frame) : undefined);
  });

  function render(scene, selectedIds, frame, inPreview, rebuildLayers = true) {
    duration = scene.durationFrames;
    locked = inPreview;
    slider.disabled = locked;
    slider.max = String(duration);
    const focus = document.activeElement;
    const focusedTrack = focus.closest('.timeline-lane')?.dataset.elementId;
    const focusFrame = focus.dataset.frame;
    if (rebuildLayers) renderLayers();
    const groups = new Map([...lanes.querySelectorAll('.layer-entry')].map(row => {
      const tracks = row.querySelector('.layer-tracks');
      const overview = row.querySelector('.layer-overview');
      tracks.replaceChildren();
      overview.replaceChildren();
      return [row.dataset.id, { tracks, overview, frames: new Set() }];
    }));
    const eventLanes = lanes.querySelector('#event-lanes');
    const audioLanes = lanes.querySelector('#audio-lanes');
    eventLanes.replaceChildren();
    audioLanes.replaceChildren();
    const sources = maskSources(scene);
    // Large imported movies have thousands of lanes; the stylesheet lets the browser skip the
    // ones outside the visible timeline (see .timeline-panel.is-large).
    panel.classList.toggle('is-large', scene.elements.length > LARGE_TIMELINE);
    let restoreFocus;
    for (const element of orderedSceneElements(scene)) {
      const layer = findElementLayer(scene, element);
      const group = groups.get(layer.id);
      // A collapsed layer shows only its summary row: skip building lanes nobody can see.
      if (group.tracks.hidden) {
        for (const key of element.keyframes) group.frames.add(key.frame);
        continue;
      }
      const lane = document.createElement('div');
      lane.className = 'timeline-lane';
      lane.classList.toggle('is-active', selectedIds.includes(element.id));
      lane.classList.toggle('is-hidden-layer', layer?.visible === false);
      lane.dataset.elementId = element.id;
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'timeline-lane-label';
      label.textContent = sources.has(element.id) ? `${element.name} · Mask` : element.name;
      label.title = layer ? `${label.textContent} · ${layer.name}` : label.textContent;
      if (element.maskId) {
        const source = scene.elements.find(item => item.id === element.maskId);
        label.title += ` · Clipped by ${source.name}`;
      }
      label.setAttribute('aria-pressed', String(selectedIds.includes(element.id)));
      label.disabled = locked;
      if (focusedTrack === element.id && !focusFrame) restoreFocus = label;
      const track = document.createElement('div');
      track.className = 'timeline-lane-track';
      const keys = element.keyframes;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i], next = keys[i + 1];
        group.frames.add(key.frame);
        if (!key.blank) {
          const band = document.createElement('span');
          band.className = 'exposure-span';
          band.style.left = position(i === 0 ? 1 : key.frame, duration) + '%';
          band.style.right = (next ? 100 - position(next.frame, duration) : 0) + '%';
          track.append(band);
          if (next && !next.blank) {
            const tween = document.createElement('span');
            tween.className = 'tween-span tween-' + key.tween;
            tween.title = `${key.tween} tween, frames ${key.frame}–${next.frame}`;
            tween.style.left = position(key.frame, duration) + '%';
            tween.style.width = (position(next.frame, duration) - position(key.frame, duration)) + '%';
            track.append(tween);
          }
        }
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = key.blank ? 'keyframe-marker blank-key' : 'keyframe-marker';
        marker.style.left = position(key.frame, duration) + '%';
        marker.dataset.frame = String(key.frame);
        marker.title = `${key.blank ? 'Blank keyframe' : 'Keyframe'} at frame ${key.frame}`;
        marker.setAttribute('aria-label', element.name + ', ' + marker.title);
        marker.disabled = locked;
        if (focusedTrack === element.id && focusFrame === marker.dataset.frame) restoreFocus = marker;
        track.append(marker);
      }
      lane.append(label, track);
      group.tracks.append(lane);
    }
    for (const { overview, frames } of groups.values()) {
      if (frames.size > OVERVIEW_DIAMONDS) {
        // Many keys: one SVG path of ticks instead of an element per frame.
        const svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('class', 'layer-overview-ticks');
        svg.setAttribute('viewBox', '0 0 100 10');
        svg.setAttribute('preserveAspectRatio', 'none');
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('d', [...frames].map(frame => `M${position(frame, duration).toFixed(3)} 3V7`).join(''));
        path.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.append(path);
        overview.append(svg);
        continue;
      }
      for (const frame of frames) {
        const tick = document.createElement('i');
        tick.style.left = position(frame, duration) + '%';
        overview.append(tick);
      }
    }
    if (scene.events?.some(event => !event.source)) {
      const lane = document.createElement('div');
      lane.className = 'timeline-lane event-lane';
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'timeline-lane-label';
      const start = scene.events.some(event => event.trigger === 'timelineStart');
      label.textContent = start ? 'Actions · Start' : 'Actions';
      if (start) {
        label.dataset.trigger = 'timelineStart';
        label.title = 'Edit timeline start actions';
      }
      label.disabled = locked;
      const track = document.createElement('div');
      track.className = 'event-track';
      for (const event of scene.events.filter(event => event.trigger === 'frameEnter')) {
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = 'event-marker';
        marker.textContent = 'ƒ';
        marker.dataset.frame = event.frame;
        marker.dataset.trigger = event.trigger;
        marker.style.left = position(Number(marker.dataset.frame), duration) + '%';
        marker.title = `Actions on frame ${event.frame}`;
        marker.setAttribute('aria-label', marker.title);
        marker.disabled = locked;
        track.append(marker);
      }
      lane.append(label, track);
      eventLanes.append(lane);
    }
    for (const clip of scene.audioClips ?? []) {
      const lane = document.createElement('div');
      lane.className = 'timeline-lane audio-lane';
      lane.dataset.clipId = clip.id;
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'timeline-lane-label';
      label.textContent = clipName(clip);
      const track = document.createElement('div');
      track.className = 'audio-track';
      const band = document.createElement('button');
      band.type = 'button';
      band.className = 'audio-span';
      const left = position(clip.start, duration);
      band.style.left = left + '%';
      band.style.right = Math.max(0, 100 - position(clip.end + 1, duration)) + '%';
      for (const button of [label, band]) {
        button.disabled = locked;
        button.dataset.frame = clip.start;
        button.title = `${label.textContent}, frames ${clip.start}–${clip.end}`;
        button.setAttribute('aria-label', button.title);
      }
      track.append(band);
      lane.append(label, track);
      audioLanes.append(lane);
    }
    restoreFocus?.focus({ preventScroll: true });
    setScale();
    readout(frame);
  }
  return { render, readout };
}
