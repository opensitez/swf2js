import { describe, expect, it } from 'vitest';
import { decodeMorphShape } from '../decoder/shape-decoder.js';

function byteAligned(bits) {
  return bits.match(/.{1,8}/g).map(part => parseInt(part.padEnd(8, '0'), 2));
}

function translation(x, y) {
  const signedByte = value => (value & 255).toString(2).padStart(8, '0');
  return byteAligned('00' + '01000' + signedByte(x) + signedByte(y));
}

function focalMorph({ stroke = false } = {}) {
  const gradient = [
    0x13, ...translation(40, -20), ...translation(-60, 80),
    0x52, // reflect spread, linear RGB, two paired stops
    5, 255, 0, 0, 255, 10, 0, 0, 255, 255,
    240, 0, 255, 0, 255, 250, 255, 255, 0, 255,
    0x80, 0xff, 0xc0, 0x00, // focal -0.5 to +0.75
  ];
  const styles = stroke
    ? [0, 1, 20, 0, 40, 0, 0x08, 0, ...gradient]
    : [1, ...gradient, 0];
  const edge = (vertical, delta) => '11' + '0100' + '0' + vertical + (delta & 63).toString(2).padStart(6, '0');
  const rectangle = edge(0, 20) + edge(1, 20) + edge(0, -20) + edge(1, -20);
  const startEdges = [stroke ? 0x01 : 0x10, ...byteAligned((stroke ? '0010001' : '0001001') + rectangle + '000000')];
  const endEdges = [0, ...byteAligned(rectangle + '000000')];
  const offset = Buffer.alloc(4);
  offset.writeUInt32LE(styles.length + startEdges.length);
  return Uint8Array.from([
    1, 0, 0x08, 0, 0x08, 0, 0x08, 0, 0x08, 0, 0,
    ...offset, ...styles, ...startEdges, ...endEdges,
  ]);
}

describe('MorphShape2 focal radial gradient decoding', () => {
  it.each([false, true])('preserves endpoint matrices, paired stops and signed focal points (stroke: %s)', stroke => {
    const morph = decodeMorphShape(focalMorph({ stroke }), 2);
    const start = stroke ? morph.startDraws[0].stroke.fill : morph.startDraws[0].fill;
    const end = stroke ? morph.endDraws[0].stroke.fill : morph.endDraws[0].fill;
    const common = { type: 'radial', spreadMode: 1, interpolationMode: 1 };
    expect(start).toEqual({
      ...common, matrix: { a: 1, d: 1, b: 0, c: 0, tx: 2, ty: -1 }, focal: -0.5,
      stops: [{ ratio: 5, color: '#ff0000' }, { ratio: 240, color: '#00ff00' }],
    });
    expect(end).toEqual({
      ...common, matrix: { a: 1, d: 1, b: 0, c: 0, tx: -3, ty: 4 }, focal: 0.75,
      stops: [{ ratio: 10, color: '#0000ff' }, { ratio: 250, color: '#ffff00' }],
    });
  });
});
