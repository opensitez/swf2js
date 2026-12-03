import { resolveStreamAudioTime } from '../swooflib/stream-time.js';
import { decodedAsset } from './media-assets.js';

// Voices exist only during preview playback. The evaluated frame is the source of time.
export function createPreviewAudio(report) {
  let context;
  const voices = new Map();
  function stop(key) {
    const voice = voices.get(key);
    if (voice) {
      voice.source.stop();
      voice.source.disconnect();
      voices.delete(key);
    }
  }
  function unlock(assets) {
    if (!assets.some(asset => asset.kind === 'audio')) return;
    try {
      context ??= new AudioContext();
      if (context.state === 'suspended') context.resume().catch(() => report('Allow sound in this browser to hear the preview'));
    } catch { report('Audio playback is unavailable in this browser'); }
  }
  function sync(assets, timelines, fps, playing) {
    const active = new Set();
    if (playing) for (const entry of timelines) {
      if (!entry.audioActive) continue;
      for (const clip of entry.timeline.audioClips ?? []) {
        if (entry.frame < clip.start || entry.frame > clip.end) continue;
        const asset = assets.find(item => item.id === clip.assetId);
        const buffer = decodedAsset(asset);
        if (!buffer) continue;
        const elapsed = clip.streamSync
          ? resolveStreamAudioTime(clip.streamSync, entry.frame - clip.start, fps)
          : (entry.frame - clip.start) / fps;
        if (elapsed == null) continue;
        if (!clip.loop && elapsed >= buffer.duration) continue;
        const key = JSON.stringify([entry.timeline.id, entry.scope, clip.id]);
        active.add(key);
        if (!context) continue;
        const voice = voices.get(key);
        const rootFrame = timelines[0].frame;
        const wrapped = entry.repeatOnTick && voice?.lastFrame === entry.frame && voice.rootFrame !== rootFrame;
        if (voice && !wrapped && voice.exposure === entry.exposure && entry.frame >= voice.lastFrame &&
            Math.abs(context.currentTime - voice.origin - elapsed) < Math.max(0.12, 1.5 / fps)) {
          voice.lastFrame = entry.frame;
          voice.rootFrame = rootFrame;
          continue;
        }
        stop(key);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = clip.loop;
        source.connect(context.destination);
        source.start(0, elapsed % buffer.duration);
        source.stop(context.currentTime + (clip.end - entry.frame + 1) / fps);
        voices.set(key, { source, scope: entry.scope, rootFrame, origin: context.currentTime - elapsed, lastFrame: entry.frame, exposure: entry.exposure });
      }
    }
    for (const key of voices.keys()) if (!active.has(key)) stop(key);
  }
  return { sync, unlock, reset(scope = []) {
    for (const [key, voice] of voices) if (scope.every((id, index) => id === voice.scope[index])) stop(key);
  } };
}
