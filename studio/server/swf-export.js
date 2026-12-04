// SWF export (studiospec/file-support.md §7): the project as scripted Preview builds it
// (buildProjectMovie), written as SWF tags by swf2js's encoder. Scripts are written as stored,
// typed actions as the AVM1 Preview compiles, so nothing is decompiled or recompiled.
import { deflateSync } from 'node:zlib';
import { buildSwf } from '../../swf2js/encoder/swf-builder.js';
import { parseProjectJson } from '../src/project-io.js';
import { MAX_TIMELINE_FRAMES } from '../src/numeric-fields.js';
import { badRequest } from './http.js';
import { audioInfo } from './audio-info.js';
import { publishSoundStreams } from './swf-streams.js';
import { decodePng, isPng } from './png-decode.js';
import { authoringMetadata } from './swf-authoring.js';
import { buildProjectMovie } from './project-movie.js';
import { publishNativeControls } from './swf-controls.js';
import { createReport } from './report.js';

const isJpeg = bytes => bytes?.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/**
 * Export `document` (a project as the editor holds it) as SWF bytes.
 * `readStoredAsset(hash)` returns the bytes of a stored media file.
 * Returns `{ bytes, version, report }`; report uses the import report format.
 */
export async function exportProjectSwf(document, { readStoredAsset = null, name = 'Project' } = {}) {
  let project;
  try {
    project = parseProjectJson(JSON.stringify(document));
  } catch (error) {
    throw badRequest(error.message);
  }
  if (project.scenes.reduce((total, scene) => total + scene.durationFrames, 0) > MAX_TIMELINE_FRAMES) {
    throw badRequest(`A SWF root timeline can contain up to ${MAX_TIMELINE_FRAMES} frames across all scenes`);
  }
  const report = createReport(name);
  const readAsset = async asset => {
    let bytes = null;
    if (typeof asset.data === 'string' && asset.data.startsWith('data:')) bytes = Buffer.from(asset.data.slice(asset.data.indexOf(',') + 1), 'base64');
    else if (asset.hash && readStoredAsset) bytes = await readStoredAsset(asset.hash);
    if (!bytes) {
      report.dropped('Media files that could not be read', asset.name ?? asset.id);
      return null;
    }
    return { bytes, mimeType: asset.type, ext: 'bin' };
  };
  const movie = await buildProjectMovie(project, { readAsset, streamAudio: 'native', nativeControls: true });

  // Scripts keep their own SWF version (from 7 on, AVM1 names are case-sensitive); movies
  // without scripts use SWF 8.
  const version = project.scripts?.length ? movie.header.version : Math.max(8, movie.header.version);

  if (movie.tags.some(tag => tag.type === 'DoABC' || tag.type === 'SymbolClass')) {
    for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) for (const element of timeline.elements) {
      if (element.type === 'control') report.dropped('Studio input controls require AVM1 in native SWF', element.name);
    }
  } else await publishNativeControls(movie, version, report);

  const files = new Map(movie.files.map(file => [`assets/${file.name}`, file.bytes]));
  publishSoundStreams(movie, files, report);
  const bitmaps = new Map();
  for (const entry of movie.assetManifest) {
    if (entry.type !== 'bitmap') continue;
    const bytes = files.get(entry.path);
    if (!bytes) continue;
    const data = new Uint8Array(bytes);
    if (isJpeg(data)) {
      bitmaps.set(entry.id, { format: 'jpeg', bytes: data });
    } else if (isPng(data)) {
      try {
        bitmaps.set(entry.id, { format: 'rgba', ...decodePng(data) });
      } catch (error) {
        report.dropped('Images that could not be decoded', `${entry.path}: ${error.message}`);
      }
    } else {
      report.dropped('Images in formats SWF cannot hold (GIF, WebP, SVG)', entry.path);
    }
  }

  // Sounds: SWF holds MP3 and PCM at 5.5, 11, 22 or 44 kHz (file-support.md §7.1.4).
  const sounds = new Map();
  const dropped = new Set();
  for (const entry of movie.assetManifest) {
    if (entry.type !== 'audio' || (entry.stream && !movie.eventSoundIds.has(entry.id))) continue;
    const bytes = files.get(entry.path);
    const sound = bytes && swfSound(new Uint8Array(bytes));
    if (sound) sounds.set(entry.id, sound);
    else {
      dropped.add(entry.id);
      report.dropped('Sounds SWF cannot hold (only MP3 and PCM WAV at 5.5, 11, 22 or 44 kHz)', entry.path);
    }
  }
  const tags = movie.tags.map(tag => tag.type === 'ExportAssets'
    ? { ...tag, assets: tag.assets.filter(asset => !dropped.has(asset.id)) } : tag);

  for (const message of movie.report) report.approximated(message.replace(/ in ActionScript preview$/, ''));
  // One version for the whole file: scripts written for an older one are read with the newer
  // rules (from SWF 7 on, names are case-sensitive).
  const versions = [...new Set((project.scripts ?? []).map(script => script.swfVersion))].sort((a, b) => a - b);
  const earlierVersions = versions.filter(sourceVersion => sourceVersion < version);
  if (earlierVersions.length) report.approximated(`Scripts from SWF ${earlierVersions.join(', ')} run as SWF ${version}`);

  const { bytes, report: encoderNotes } = buildSwf({
    version,
    frameSize: movie.header.frameSize,
    frameRate: movie.header.frameRate,
    background: movie.backgroundColor,
    displayList: movie.displayList,
    tags,
    makeMetadata: version >= 8 ? authoringMetadata(movie.authoringVariants) : null,
    libraryTags: movie.nativeLibrary?.rawTags,
    libraryMaxId: movie.nativeLibrary?.maxId,
    bitmaps,
    sounds,
    zlib: data => new Uint8Array(deflateSync(data)),
  });
  for (const message of encoderNotes) report.approximated(message);
  return { bytes, version, report: report.finish(`Exported as SWF ${version}.`) };
}

const SWF_RATES = [5512, 11025, 22050, 44100];

/** `DefineSound` fields for MP3 or PCM WAV bytes at a rate SWF holds, or null. */
function swfSound(bytes) {
  const info = audioInfo(bytes);
  if (!info || !SWF_RATES.includes(info.sampleRate) || !info.sampleCount) return null;
  const base = { sampleRate: info.sampleRate, isStereo: info.channels === 2, sampleCount: info.sampleCount };
  if (info.format === 'mp3') {
    // MP3 sound data starts with SeekSamples (SI16), then the frames; ID3 tags are left out.
    const frames = bytes.subarray(info.dataOffset);
    const data = new Uint8Array(2 + frames.length);
    data.set(frames, 2);
    return { ...base, codecId: 2, is16bit: true, data };
  }
  if (info.format === 'wav' && info.pcm && (info.bits === 8 || info.bits === 16) && info.channels <= 2) {
    return { ...base, codecId: 3, is16bit: info.bits === 16, data: bytes.subarray(info.dataOffset, info.dataOffset + info.dataLength) };
  }
  return null;
}
