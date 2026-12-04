// Each anchor stores its coordinates and only the handles it uses. Studio's cubic
// handles and sub-twip registration offsets keep their original numeric precision.
function packContour(points) {
  const stream = [];
  for (const { x, y, handleIn, handleOut } of points) {
    const flags = (handleIn?.x || handleIn?.y ? 1 : 0) | (handleOut?.x || handleOut?.y ? 2 : 0);
    stream.push(flags, x, y);
    if (flags & 1) stream.push(handleIn.x, handleIn.y);
    if (flags & 2) stream.push(handleOut.x, handleOut.y);
  }
  return stream;
}

function validateContour(stream, minimum, label) {
  if (!Array.isArray(stream)) throw new Error(`${label} must be a path stream`);
  let count = 0;
  for (let i = 0; i < stream.length; count++) {
    const flags = stream[i++];
    if (!Number.isInteger(flags) || flags < 0 || flags > 3) throw new Error(`Invalid path flags in ${label}`);
    const end = i + 2 + (flags & 1 ? 2 : 0) + (flags & 2 ? 2 : 0);
    for (; i < end; i++) {
      if (!Number.isFinite(stream[i]) || Math.abs(stream[i]) > 100000) throw new Error(`Invalid path coordinates in ${label}`);
    }
  }
  if (count < minimum) throw new Error(`${label} needs at least ${minimum} path points`);
}

function unpackContour(stream) {
  const points = [];
  for (let i = 0; i < stream.length;) {
    const flags = stream[i++];
    const x = stream[i++], y = stream[i++];
    const handleIn = (flags & 1) ? { x: stream[i++], y: stream[i++] } : { x: 0, y: 0 };
    const handleOut = (flags & 2) ? { x: stream[i++], y: stream[i++] } : { x: 0, y: 0 };
    points.push({ x, y, handleIn, handleOut });
  }
  return points;
}

// An unopened symbol can be validated, saved and journaled without allocating
// point objects. Reading or editing its geometry switches to the editor's normal array.
const pending = new WeakMap();
function deferPoints(target, field, stream, decode) {
  if (!pending.has(target)) pending.set(target, {});
  pending.get(target)[field] = stream;
  function assign(value) {
    Object.defineProperty(target, field, { value, enumerable: true, configurable: true, writable: true });
    delete pending.get(target)[field];
    return value;
  }
  Object.defineProperty(target, field, {
    enumerable: true, configurable: true, get: () => assign(decode(stream)), set: assign,
  });
}

export function readCompactGeometry(source, target, closed, label) {
  if (source.pointStream !== undefined) {
    if (source.points !== undefined) throw new Error(`Conflicting path points in ${label}`);
    validateContour(source.pointStream, closed ? 3 : 2, label);
    deferPoints(target, 'points', source.pointStream, unpackContour);
  }
  if (source.contourStreams !== undefined) {
    if (!closed || source.subpaths !== undefined || !Array.isArray(source.contourStreams) || source.contourStreams.length > 4096) {
      throw new Error(`Invalid contour streams in ${label}`);
    }
    for (const stream of source.contourStreams) validateContour(stream, 3, label);
    deferPoints(target, 'subpaths', source.contourStreams, streams => streams.map(unpackContour));
  }
}

export function writeCompactGeometry(source, copy) {
  const streams = pending.get(source);
  if (streams?.points) copy.pointStream = streams.points.slice();
  else if (source.points !== undefined) copy.pointStream = packContour(source.points);
  if (streams?.subpaths) copy.contourStreams = streams.subpaths.map(stream => stream.slice());
  else if (source.subpaths !== undefined) copy.contourStreams = source.subpaths.map(packContour);
  return copy;
}

export function copyCompactRecord(source) {
  const copy = {};
  for (const key of Object.keys(source)) {
    if (key !== 'points' && key !== 'subpaths') copy[key] = source[key];
  }
  return writeCompactGeometry(source, copy);
}

export function packImportedTimelines(timelines) {
  for (const timeline of timelines) {
    for (const element of timeline.elements) {
      if (element.type !== 'path') continue;
      for (const record of [element, ...(element.keyframes ?? [])]) {
        writeCompactGeometry(record, record);
        delete record.points;
        delete record.subpaths;
      }
    }
  }
}
