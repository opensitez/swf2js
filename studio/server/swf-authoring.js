// Small XMP hints for definitions Studio generates to implement placement behavior.
// A changed tag stream falls back to ordinary SWF import, including all artwork and code.
import { createHash } from 'node:crypto';
import { TAG } from '../../swf2js/decoder/tag-types.js';

const prefix = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:swoof="urn:swoof:studio:1"';
const suffix = '/></rdf:RDF>';

function addTag(hash, code, data, header) {
  header.writeUInt16LE(code);
  header.writeUInt32LE(data.length, 2);
  hash.update(header).update(data);
}

// Each row stores a kind, the generated SWF character ID and its source character ID.
// 'w' wraps artwork in a native button, 'b' adds a handler to a button copy, and 's'
// overrides sprite playback. Sprite rows also record the source loop and automatic-stop bits.
export function authoringMetadata(rows) {
  if (!rows?.length) return null;
  const payload = Buffer.from(JSON.stringify(rows)).toString('base64');
  return encodedTags => {
    const hash = createHash('sha256').update(payload);
    const header = Buffer.alloc(6);
    for (const tag of encodedTags) {
      const word = tag[0] | tag[1] << 8;
      addTag(hash, word >>> 6, tag.subarray((word & 63) === 63 ? 6 : 2), header);
    }
    return `${prefix} swoof:parts="${payload}" swoof:sha256="${hash.digest('hex')}"${suffix}`;
  };
}

export function readAuthoringMetadata(tags) {
  const meta = tags[1];
  if (meta?.code !== TAG.Metadata || meta.data.length > 4 * 1024 * 1024) return [];
  const xml = Buffer.from(meta.data).toString('utf8');
  if (!xml.startsWith(prefix) || !xml.endsWith(suffix + '\0')) return [];
  const match = /^ swoof:parts="([a-zA-Z0-9+/=]+)" swoof:sha256="([a-f0-9]{64})"$/.exec(xml.slice(prefix.length, -suffix.length - 1));
  if (!match) return [];
  const hash = createHash('sha256').update(match[1]), header = Buffer.alloc(6);
  for (const tag of tags) if (tag !== meta) addTag(hash, tag.code, tag.data, header);
  if (hash.digest('hex') !== match[2]) return [];
  try {
    const rows = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
    const id = n => Number.isInteger(n) && n > 0 && n <= 65535;
    if (!Array.isArray(rows) || rows.length > 65535 || !rows.every(row =>
      Array.isArray(row) && ['w', 'b', 's'].includes(row[0]) && id(row[1]) && id(row[2]) && row[1] !== row[2] &&
      (row[0] === 's' ? row.length === 5 && [0, 1].includes(row[3]) && [0, 1].includes(row[4]) && !(row[3] && row[4]) : row.length === 3))) return [];
    const generated = new Set(rows.map(row => row[1]));
    return generated.size === rows.length && rows.every(row => !generated.has(row[2])) ? rows : [];
  } catch { return []; }
}

// Only a final, separate stop() tag is interchangeable with Studio's once mode.
export function finalStopIndex(tags) {
  let i = tags.length - 1;
  if (tags[i]?.code === TAG.End) i--;
  if (tags[i]?.code !== TAG.ShowFrame) return -1;
  for (i--; i >= 0 && tags[i].code !== TAG.ShowFrame; i--) {
    if (tags[i].code !== TAG.DoAction) continue;
    const data = tags[i].data;
    return data.length === 2 && data[0] === 7 && data[1] === 0 ? i : -1;
  }
  return -1;
}

export function matchingSprites(base, variant, baseLoops, baseStop) {
  if (base?.type !== 'Sprite' || variant?.type !== 'Sprite' || base.frameCount !== variant.frameCount) return false;
  const a = base.tags, b = variant.tags;
  const aStop = baseStop ? finalStopIndex(a) : -1;
  if (baseStop && aStop < 0) return false;
  const bStop = baseLoops && b.length === a.length + 1 ? finalStopIndex(b) : -1;
  // Equal multi-frame clips may have explicit timeline control. Only fold the
  // proved placement override, where one separate terminal stop distinguishes them.
  if (base.frameCount > 1 && aStop < 0 && bStop < 0) return false;
  if (a.length - (aStop >= 0) !== b.length - (bStop >= 0)) return false;
  for (let ai = 0, bi = 0; ai < a.length; ai++, bi++) {
    if (ai === aStop) ai++;
    if (bi === bStop) bi++;
    if (a[ai].code !== b[bi].code || !Buffer.from(a[ai].data).equals(b[bi].data)) return false;
  }
  return true;
}
