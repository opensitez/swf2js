import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { encodeBitmap, encodePng } from '../emitter/asset-encoder.js';

function lossless2(format, width, pixelData, paletteSize) {
  const header = Buffer.from([1, 0, format, width, 0, 1, 0]);
  const paletteHeader = paletteSize === undefined ? Buffer.alloc(0) : Buffer.of(paletteSize - 1);
  return decodeTag({
    code: TAG.DefineBitsLossless2,
    data: Buffer.concat([header, paletteHeader, deflateSync(Buffer.from(pixelData))]),
  });
}

describe('JPEG bitmap tags carrying PNG or GIF89a', () => {
  it.each([
    ['DefineBitsJPEG2', TAG.DefineBitsJPEG2, 2],
    ['DefineBitsJPEG3', TAG.DefineBitsJPEG3, 6],
    ['DefineBitsJPEG4', TAG.DefineBitsJPEG4, 8],
  ])('exports the original image data from %s', (_name, code, headerSize) => {
    const transparentPng = encodePng(Uint8Array.of(127, 60, 30, 0), 1, 1);
    const transparentGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
    for (const [ext, bytes] of [['png', transparentPng], ['gif', transparentGif]]) {
      const header = Buffer.alloc(headerSize);
      header.writeUInt16LE(1);
      if (headerSize > 2) header.writeUInt32LE(bytes.length, 2);
      const bitmap = decodeTag({ code, data: Buffer.concat([header, bytes]) });
      const encoded = encodeBitmap(bitmap);

      expect(encoded).toMatchObject({ ext, mimeType: 'image/' + ext, width: 1, height: 1 });
      expect(Buffer.from(encoded.data)).toEqual(Buffer.from(bytes));
      expect(encoded.alphaData).toBeUndefined();
    }
  });
});

describe('DefineBitsLossless', () => {
  it('skips the 32-bit alignment padding on odd-width PIX15 rows', () => {
    const bitmap = decodeTag({
      code: TAG.DefineBitsLossless,
      data: Buffer.concat([
        Buffer.of(1, 0, 4, 3, 0, 2, 0),
        deflateSync(Buffer.of(
          0x7c, 0x00, 0x03, 0xe0, 0x00, 0x1f, 0xff, 0xff,
          0x00, 0x1f, 0x7c, 0x00, 0x03, 0xe0, 0xff, 0xff,
        )),
      ]),
    });
    const red = [248, 0, 0, 255];
    const green = [0, 248, 0, 255];
    const blue = [0, 0, 248, 255];

    expect(bitmap.rawData).toEqual(Uint8Array.of(...red, ...green, ...blue, ...blue, ...red, ...green));
  });
});

describe('DefineBitsLossless2', () => {
  it('exports direct premultiplied ARGB as a straight RGBA PNG', () => {
    const bitmap = lossless2(5, 4, [
      128, 128, 64, 32,
      170, 100, 2, 0,
      255, 31, 127, 191,
      0, 0, 0, 0,
    ]);
    const pixels = [
      255, 128, 64, 128,
      150, 3, 0, 170,
      31, 127, 191, 255,
      0, 0, 0, 0,
    ];
    expect(bitmap.rawData).toEqual(Uint8Array.from(pixels));

    const png = Buffer.from(encodeBitmap(bitmap).data);
    const idatLength = png.readUInt32BE(33);
    expect(png.toString('ascii', 37, 41)).toBe('IDAT');
    expect(inflateSync(png.subarray(41, 41 + idatLength))).toEqual(Buffer.from([0, ...pixels]));
  });

  it('uses RGBA palette entries with padded index rows', () => {
    const bitmap = lossless2(3, 2, [
      240, 80, 24, 255,
      0, 0, 0, 0,
      1, 0, 0xff, 0xff,
    ], 2);

    expect(bitmap.rawData).toEqual(Uint8Array.of(0, 0, 0, 0, 240, 80, 24, 255));
  });
});
