import { assetSource, decodeAsset, decodedAsset, importAsset, readClips } from './media-assets.js';

const MEDIA_FILE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|wav|mp3|m4a|aac|ogg|oga|opus|flac)$/i;
const UPLOADS_AT_ONCE = 4;

export function createMediaLibrary({ project, makeId, state, placeBitmap, commit, report, upload = async () => null, dropTargets = [] }) {
  const el = id => document.getElementById(id);
  const files = el('media-files'), library = el('media-library'), clips = el('timeline-audio');
  const start = el('audio-start'), end = el('audio-end'), loop = el('audio-loop');
  let loading = 0;
  function selectedAsset() { return project.assets.find(asset => asset.id === library.value); }
  function selectedClip() { return state().timeline.audioClips?.find(clip => clip.id === clips.value); }
  function options(select, items, placeholder) {
    const previous = select.value;
    const choices = items.length ? items : [['', placeholder]];
    if (select.options.length !== choices.length || choices.some(([value, label], i) =>
      select.options[i]?.value !== value || select.options[i]?.text !== label)) {
      select.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
      if (choices.some(([id]) => id === previous)) select.value = previous;
    }
  }
  function render() {
    const { timeline, locked, layerLocked } = state();
    const assets = project.assets;
    options(library, assets.map(asset => [asset.id, asset.name]), 'No media imported');
    options(clips, (timeline.audioClips ?? []).map(clip => [clip.id,
      `${assets.find(asset => asset.id === clip.assetId).name} · ${clip.soundInfo?.syncStop ? 'Stop at ' + clip.start : clip.start + '–' + clip.end}`]), 'No sound clips');
    const asset = selectedAsset(), clip = selectedClip();
    files.disabled = locked || loading;
    el('media-import').disabled = files.disabled;
    library.disabled = !assets.length;
    el('media-place').disabled = locked || !asset || (asset.kind === 'image' && layerLocked);
    el('media-place').textContent = asset?.kind === 'audio' ? 'Add sound at playhead' : 'Place image';
    el('media-remove').disabled = locked || !asset;
    el('audio-section').hidden = !timeline.audioClips?.length;
    el('audio-settings').disabled = locked;
    if (clip) {
      start.max = end.max = timeline.durationFrames;
      end.disabled = loop.disabled = !!clip.soundInfo?.syncStop;
      start.value = clip.start; end.value = clip.end; loop.checked = clip.loop;
    }
    const image = el('media-thumbnail');
    if (asset?.kind === 'image') {
      const source = assetSource(asset);
      if (image.getAttribute('src') !== source) image.src = source;
      image.hidden = false;
    } else {
      image.hidden = true;
      image.removeAttribute('src');
    }
  }
  library.onchange = clips.onchange = render;
  el('media-import').onclick = () => files.click();
  // Store one file: on the server for saved projects, embedded in the document otherwise.
  async function readFile(file) {
    const label = document.createElement('label');
    const meter = document.createElement('progress');
    meter.max = Math.max(1, file.size);
    meter.value = 0;
    label.append(file.name, meter);
    el('media-transfers').append(label);
    const update = bytes => { meter.value = bytes; };
    try {
      const stored = await upload(file, update);
      if (!stored) return await importAsset(file, makeId('asset'), update);
      const asset = { id: makeId('asset'), name: stored.name, kind: stored.kind, type: stored.type,
        hash: stored.hash, bytes: stored.bytes, src: stored.src };
      await decodeAsset(asset);
      return asset;
    } finally { label.remove(); }
  }

  async function importFiles(batch, { onImported } = {}) {
    batch = batch.filter(file => file.type.startsWith('image/') || file.type.startsWith('audio/') || MEDIA_FILE.test(file.name));
    if (!batch.length) return report('Choose image or audio files', true);
    if (state().locked) return;
    const owner = project.assets;
    loading++;
    render();
    const imported = [], failed = [];
    let next = 0, done = 0;
    const progress = () => batch.length > 1 && report(`Imported ${done} of ${batch.length} files…`);
    async function worker() {
      while (next < batch.length) {
        const file = batch[next++];
        try {
          imported.push(await readFile(file));
        } catch (error) {
          failed.push(error.message);
        }
        done++;
        progress();
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(UPLOADS_AT_ONCE, batch.length) }, worker));
      if (project.assets !== owner || state().locked) return;
      if (imported.length) {
        imported.sort((a, b) => batch.findIndex(file => file.name === a.name) - batch.findIndex(file => file.name === b.name));
        owner.push(...imported);
        commit();
        library.value = imported[0].id;
        onImported?.(imported);
      }
      if (failed.length) report(failed.join('. '), true);
      else report(`Imported ${imported.map(item => item.name).join(', ')}`);
    } finally { loading--; render(); }
  }
  files.onchange = () => {
    const batch = [...files.files];
    files.value = '';
    if (batch.length) importFiles(batch);
  };
  for (const { element, onDrop } of dropTargets) {
    const hasFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
    element.addEventListener('dragover', event => {
      if (!hasFiles(event) || state().locked) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      element.classList.add('is-drop-target');
    });
    element.addEventListener('dragleave', event => {
      if (!element.contains(event.relatedTarget)) element.classList.remove('is-drop-target');
    });
    element.addEventListener('drop', event => {
      element.classList.remove('is-drop-target');
      if (!hasFiles(event) || state().locked) return;
      event.preventDefault();
      importFiles([...event.dataTransfer.files], { onImported: assets => onDrop?.(assets, event) });
    });
  }
  function addClip(asset, frame) {
    const { timeline } = state();
    const media = decodedAsset(asset);
    const clip = { id: makeId('clip'), assetId: asset.id, start: frame,
      end: Math.min(timeline.durationFrames, frame + Math.ceil(media.duration * project.stage.frameRate) - 1), loop: false };
    (timeline.audioClips ??= []).push(clip);
    commit();
    clips.value = clip.id;
    render();
  }
  function place(asset, point) {
    const { frame, locked, layerLocked } = state();
    if (!asset || locked) return;
    if (asset.kind === 'image') {
      if (!layerLocked) placeBitmap(asset, decodedAsset(asset), point);
    } else {
      addClip(asset, frame);
    }
  }
  el('media-place').onclick = () => place(selectedAsset());
  el('media-remove').onclick = () => {
    const asset = selectedAsset();
    if (!asset || state().locked) return;
    const owner = [...project.scenes, ...project.symbols].find(timeline =>
      timeline.elements.some(item => item.assetId === asset.id || item.bitmapStroke?.assetId === asset.id) || timeline.audioClips?.some(clip => clip.assetId === asset.id) ||
      Object.values(timeline.buttonSounds ?? {}).some(cue => cue.assetId === asset.id));
    if (owner) return report(`Remove the placements in ${owner.name} before removing ${asset.name}`, true);
    project.assets = project.assets.filter(item => item !== asset);
    commit();
  };
  el('audio-settings').onchange = () => {
    const { timeline, locked } = state();
    const clip = selectedClip();
    if (!clip || locked) return;
    try {
      const [next] = readClips([{ ...clip, start: start.valueAsNumber, end: clip.soundInfo?.syncStop ? start.valueAsNumber : end.valueAsNumber, loop: loop.checked }], timeline, project.assets);
      if (next.soundInfo && !next.soundInfo.syncStop) {
        if (clip.end !== next.end) next.cutAtEnd = true;
        if (clip.loop !== next.loop) {
          next.soundInfo.loopCount = next.loop ? 65535 : null;
          next.cutAtEnd = true;
        }
      }
      Object.assign(clip, next);
      commit();
    } catch (error) { report(error.message, true); render(); }
  };
  el('audio-remove').onclick = () => {
    const { timeline, locked } = state();
    if (locked || !selectedClip()) return;
    timeline.audioClips = timeline.audioClips.filter(clip => clip.id !== clips.value);
    if (!timeline.audioClips.length) delete timeline.audioClips;
    commit();
  };
  return { render, importFiles, place, selectClip(id) {
    clips.value = id;
    if (el('toggle-dock').offsetWidth && el('toggle-dock').getAttribute('aria-expanded') !== 'true') el('toggle-dock').click();
    el('tab-library').click();
    render();
    start.focus();
  } };
}
