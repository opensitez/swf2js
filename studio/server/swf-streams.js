// Native sound packets follow their owning timeline. Imported clips keep the original packet
// boundaries, including the SWF sample count and signed seek prefix on MP3 blocks.
import { audioInfo, mp3Frame } from './audio-info.js';

const rates = [5512, 11025, 22050, 44100];

function rebuildPackets(segment, bytes, fps) {
  const info = audioInfo(bytes);
  const rate = rates.indexOf(info?.sampleRate);
  if (rate < 0 || info.format !== 'mp3' && (!info.pcm || ![8, 16].includes(info.bits))) return null;
  const mp3 = info.format === 'mp3';
  const signed16 = value => value >= -32768 && value <= 32767;
  if (mp3 && (!signed16(segment.streamSync.latencySeek) ||
      segment.streamSync.seekMap.some(block => block.sampleCount > 65535 || !signed16(block.seekSamples)))) return null;
  const mode = rate * 4 + (info.bits === 16 || mp3 ? 2 : 0) + (info.channels === 2 ? 1 : 0);
  const header = Buffer.alloc(mp3 ? 6 : 4);
  header[0] = mode; header[1] = (mp3 ? 2 : 3) * 16 + mode;
  header.writeUInt16LE(Math.min(65535, Math.round(info.sampleRate / fps)), 2);
  if (mp3) header.writeInt16LE(segment.streamSync.latencySeek, 4);
  const packets = [];
  let offset = info.dataOffset, sample = 0;
  for (const block of segment.streamSync.seekMap) {
    let data;
    if (mp3) {
      while (sample < block.audioSampleStart) {
        const frame = mp3Frame(bytes, offset);
        if (!frame) return null;
        offset += frame.length; sample += frame.samples;
      }
      const start = offset;
      while (sample < block.audioSampleStart + block.sampleCount) {
        const frame = mp3Frame(bytes, offset);
        if (!frame || offset + frame.length > bytes.length) return null;
        offset += frame.length; sample += frame.samples;
      }
      const prefix = Buffer.alloc(4);
      prefix.writeUInt16LE(block.sampleCount, 0);
      prefix.writeInt16LE(block.seekSamples, 2);
      data = Buffer.concat([prefix, bytes.subarray(start, offset)]);
    } else {
      const stride = info.channels * info.bits / 8;
      const begin = info.dataOffset + block.audioSampleStart * stride;
      if (begin + block.sampleCount * stride > bytes.length) return null;
      data = bytes.subarray(begin, begin + block.sampleCount * stride);
    }
    packets.push({ frame: block.frame - segment.streamStart, bytes: data });
  }
  return { header: header.toString('base64'), code: 45, frame: 0, packets };
}

export function publishSoundStreams(movie, files, report) {
  const headers = new Map();
  for (const segment of movie.assetManifest.filter(asset => asset.stream)) {
    const bytes = files.get(segment.path);
    const frames = segment.spriteStream ? movie.displayList.characters[segment.spriteStream]?.frames : movie.displayList.frames;
    if (!bytes || !frames) continue;
    const source = segment.nativeStream ?? rebuildPackets(segment, bytes, movie.header.frameRate);
    if (!source) { report.dropped('Sound streams with unreadable media', segment.path); continue; }
    // A root stream can span Studio scenes. Its original header appears only once.
    const headFrame = Math.max(0, segment.streamStart + source.frame);
    const owner = segment.spriteStream ?? 0;
    if (headers.get(owner) !== segment.path || !frames[headFrame]?.streamHead) {
      const target = frames[headers.get(owner) === segment.path ? segment.streamStart : headFrame];
      if (target) target.streamHead = { code: source.code, rawData: Buffer.from(source.header, 'base64') };
      headers.set(owner, segment.path);
    }
    for (const packet of source.packets) {
      const position = segment.streamStart + packet.frame;
      if (position < 0 || position >= segment.streamEnd || !frames[position]) continue;
      let rawData = packet.bytes;
      if (!rawData && packet.data !== undefined) rawData = Buffer.from(packet.data, 'base64');
      if (!rawData && packet.offset + packet.length <= bytes.length) {
        const payload = bytes.subarray(packet.offset, packet.offset + packet.length);
        rawData = packet.prefix ? Buffer.concat([Buffer.from(packet.prefix, 'base64'), payload]) : payload;
      }
      if (!rawData) { report.dropped('Sound stream packet outside the media file', segment.path); continue; }
      (frames[position].streamBlocks ??= []).push({ rawData });
    }
  }
}
