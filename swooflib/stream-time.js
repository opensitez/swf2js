/** Convert a SWF stream frame to media time, or null before its first block. */
export function resolveStreamAudioTime(streamSync, frame, frameRate) {
  var rate = streamSync && streamSync.sampleRate || 44100;
  var fps = Math.max(1, frameRate || 30);
  var targetFrame = Math.max(0, frame | 0);
  var blocks = streamSync && streamSync.seekMap || [];
  if (!blocks.length) return targetFrame / fps;
  if (targetFrame < (blocks[0].frame | 0)) return null;
  var lo = 0, hi = blocks.length;
  while (lo + 1 < hi) {
    var mid = lo + ((hi - lo) >> 1);
    if ((blocks[mid].frame | 0) <= targetFrame) lo = mid;
    else hi = mid;
  }
  var block = blocks[lo];
  var seek = block.seekSamples | 0;
  var latency = lo === 0 ? 0 : (streamSync.latencySeek | 0);
  var samples = (Number(block.audioSampleStart) || 0) + latency + seek;
  samples += Math.round((targetFrame - (block.frame | 0)) * rate / fps);
  return Math.max(0, samples) / rate;
}
