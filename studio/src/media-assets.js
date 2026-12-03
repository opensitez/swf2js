export const imageFits = ['contain', 'cover', 'stretch'];

const SERVED_TYPES = /^(image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)|audio\/(wav|mpeg|ogg|flac|mp4|aac))$/;

export function readAssets(raw) {
  if (!Array.isArray(raw)) throw new Error('Assets must be an array');
  const ids = new Set();
  return raw.map(asset => {
    const entry = readAsset(asset, ids);
    // A sound exported for scripts keeps its export name (Sound.attachSound).
    if (asset.linkage !== undefined) {
      if (asset.kind !== 'audio' || typeof asset.linkage !== 'string' || !asset.linkage.trim() || asset.linkage.length > 256) {
        throw new Error(`The linkage name of ${asset.name} must be text, on a sound`);
      }
      entry.linkage = asset.linkage;
    }
    return entry;
  });
}

function readAsset(asset, ids) {
  if (!asset || typeof asset.id !== 'string' || !asset.id.trim() || ids.has(asset.id)) throw new Error('Each asset needs a unique ID');
  ids.add(asset.id);
  if (typeof asset.name !== 'string' || !asset.name.trim()) throw new Error('Each asset needs a file name');
  if (!['image', 'audio'].includes(asset.kind)) throw new Error(`${asset.name} must be an image or a sound`);
  if (asset.data === undefined && asset.hash !== undefined) {
    // A served asset references content-addressed bytes stored beside the project.
    if (typeof asset.hash !== 'string' || !/^[0-9a-f]{64}$/.test(asset.hash) ||
        typeof asset.type !== 'string' || !SERVED_TYPES.test(asset.type) || !asset.type.startsWith(asset.kind + '/') ||
        typeof asset.src !== 'string' || !asset.src.startsWith(`assets/${asset.hash}.`) ||
        !Number.isInteger(asset.bytes) || asset.bytes < 1) {
      throw new Error(`The stored media entry for ${asset.name} is invalid`);
    }
    return { id: asset.id, name: asset.name, kind: asset.kind, type: asset.type, hash: asset.hash, bytes: asset.bytes, src: asset.src };
  }
  if (typeof asset.data !== 'string' ||
      !asset.data.startsWith('data:' + asset.kind + '/') ||
      !/^data:(?:image|audio)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/i.test(asset.data)) {
    throw new Error(`Embed the ${asset.name} file in the project as base64 media`);
  }
  return { id: asset.id, name: asset.name, kind: asset.kind, data: asset.data };
}

// Served assets resolve through the open project's media route; embedded ones use their data URL.
let resolveStored = () => { throw new Error('Open the project from the server to load its media'); };
export function setAssetResolver(resolver) { resolveStored = resolver; }
export function assetSource(asset) { return asset.data ?? resolveStored(asset); }

export function readClips(raw, timeline, assets) {
  if (!Array.isArray(raw)) throw new Error('Audio clips must be an array');
  const ids = new Set();
  return raw.map(clip => {
    if (!clip || typeof clip.id !== 'string' || !clip.id.trim() || ids.has(clip.id)) throw new Error('Each audio clip needs a unique ID');
    ids.add(clip.id);
    if (!assets.some(asset => asset.kind === 'audio' && asset.id === clip.assetId)) throw new Error('Audio clip references a missing sound');
    if (!Number.isInteger(clip.start) || !Number.isInteger(clip.end) ||
        clip.start < 1 || clip.end < clip.start || clip.end > timeline.durationFrames) {
      throw new Error(`Choose clip frames between 1 and ${timeline.durationFrames}, with the end at or after the start`);
    }
    if (clip.loop !== undefined && typeof clip.loop !== 'boolean') throw new Error('Clip loop must be a boolean');
    const result = { id: clip.id, assetId: clip.assetId, start: clip.start, end: clip.end, loop: clip.loop ?? false };
    if (clip.streamSync !== undefined) {
      const sync = clip.streamSync;
      if (!sync || !Number.isInteger(sync.sampleRate) || sync.sampleRate <= 0 || !Number.isInteger(sync.latencySeek) ||
          !Number.isInteger(sync.codec) || !Array.isArray(sync.seekMap) || !sync.seekMap.length) throw new Error('Invalid audio stream timing');
      const seekMap = sync.seekMap.map((block, i) => {
        if (!block || ![block.frame, block.audioSampleStart, block.sampleCount, block.seekSamples].every(Number.isSafeInteger) ||
            block.audioSampleStart < 0 || block.sampleCount < 0 || (i && block.frame <= sync.seekMap[i - 1].frame)) throw new Error('Invalid audio stream seek map');
        const { frame, audioSampleStart, sampleCount, seekSamples } = block;
        return { frame, audioSampleStart, sampleCount, seekSamples };
      });
      result.streamSync = { codec: sync.codec, sampleRate: sync.sampleRate, latencySeek: sync.latencySeek, seekMap };
    }
    return result;
  });
}

// Crop alignment ranges from the first edge (0) to the last edge (100).
export function bitmapLayout(width, height, sourceWidth, sourceHeight, fit, cropX = 50, cropY = 50, crop = null) {
  // A source rectangle shows exactly that part of the image, stretched to the box.
  if (crop) {
    const scaleX = width / crop.width, scaleY = height / crop.height;
    return { scaleX, scaleY, x: -width / 2 - crop.x * scaleX, y: -height / 2 - crop.y * scaleY, width, height };
  }
  let scaleX = width / sourceWidth, scaleY = height / sourceHeight;
  if (fit !== 'stretch') scaleX = scaleY = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const imageWidth = sourceWidth * scaleX, imageHeight = sourceHeight * scaleY;
  const x = fit === 'cover' ? -width / 2 - (imageWidth - width) * cropX / 100 : -imageWidth / 2;
  const y = fit === 'cover' ? -height / 2 - (imageHeight - height) * cropY / 100 : -imageHeight / 2;
  return { scaleX, scaleY, x, y,
    width: Math.min(width, imageWidth), height: Math.min(height, imageHeight) };
}

const decoded = new WeakMap();
let decoder;
export async function decodeAsset(asset) {
  if (decoded.has(asset)) return decoded.get(asset);
  let media;
  try {
    if (asset.kind === 'image') {
      media = new Image();
      media.src = assetSource(asset);
      await media.decode();
      if (!media.naturalWidth || !media.naturalHeight) throw new Error();
    } else {
      decoder ??= new OfflineAudioContext(1, 1, 44100);
      const response = await fetch(assetSource(asset));
      if (!response.ok) throw new Error();
      const bytes = await response.arrayBuffer();
      media = await decoder.decodeAudioData(bytes);
    }
  } catch {
    throw new Error(`This browser could not decode ${asset.name}`);
  }
  decoded.set(asset, media);
  return media;
}
export function decodedAsset(asset) { return decoded.get(asset); }

export async function importAsset(file, id) {
  const extension = file.name.split('.').pop().toLowerCase();
  const commonTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
    wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg',
    oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };
  const type = /^(image|audio)\//i.test(file.type) ? file.type.toLowerCase().split(';')[0] : commonTypes[extension] ?? '';
  const kind = type.split('/')[0];
  if (!['audio', 'image'].includes(kind)) throw new Error(`Choose an image or audio file for ${file.name}`);
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file.type === type ? file : file.slice(0, file.size, type));
  });
  const asset = { id, kind, name: file.name, data };
  await decodeAsset(asset);
  return asset;
}
