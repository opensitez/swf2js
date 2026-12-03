import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

describe('authored PlaceObject3 filters', () => {
  it('paints filters in tag order and preserves or clears them on move records', () => {
    const filterCalls = [];
    const readbackHints = [];
    class Canvas {
      constructor() {
        this.width = 64;
        this.height = 64;
        const stack = [];
        this.ctx = {
          canvas: this, filter: 'none', globalAlpha: 1,
          save() { stack.push(this.filter); },
          restore() { this.filter = stack.pop(); },
          clearRect() {}, setTransform() {}, fillRect() {},
          drawImage(source) {
            if (source.fixtureBitmap) this.pixels = Uint8ClampedArray.of(10, 20, 30, 128, 10, 20, 30, 128);
          },
          pixels: new Uint8ClampedArray(8),
          getImageData() {
            readbackHints.push(this.willReadFrequently);
            const data = new Uint8ClampedArray(this.canvas.width * this.canvas.height * 4);
            data.set(this.pixels);
            return { data };
          },
          putImageData({ data }) {
            this.pixels = data.slice(0, 8);
            const shifted = 4 * this.canvas.width * 4;
            filterCalls.push(data[shifted + 3] ? [...data.slice(shifted, shifted + 4)] : [...this.pixels.slice(0, 4)]);
          },
        };
      }
      getContext(_type, options) {
        this.ctx.willReadFrequently = options?.willReadFrequently === true;
        return this.ctx;
      }
    }
    const filters = [
      { type: 'blur', blurX: 0, blurY: 3, passes: 1 },
      { type: 'colorMatrix', matrix: [1, 0, 0, 0, 5, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0] },
      { type: 'convolution', matrixX: 1, matrixY: 1, matrix: [2], divisor: 1, bias: 4, preserveAlpha: true, clamp: true },
      { type: 'bevel', angle: 0, distance: 1, strength: 6, inner: true, compositeSource: true,
        highlightColor: { r: 240, g: 48, b: 12, a: 255 }, shadowColor: { r: 0, g: 0, b: 0, a: 255 } },
      { type: 'gradientGlow', distance: 0, strength: 6, inner: true,
        colors: [{ r: 0, g: 0, b: 0, a: 0 }, { r: 0, g: 255, b: 0, a: 255 }], ratios: [0, 255] },
      { type: 'gradientBevel', distance: 1, strength: 6, inner: true,
        colors: [{ r: 0, g: 0, b: 255, a: 255 }, { r: 0, g: 0, b: 0, a: 0 }], ratios: [0, 128] },
      { type: 'dropShadow', blurX: 0, blurY: 0, color: { r: 1, g: 2, b: 3, a: 51 },
        strength: 1, distance: 4, angle: Math.PI / 2 },
    ];
    const symbols = new SymbolTable();
    symbols.set(1, { type: 'Bitmap', characterId: 1 });
    const done = { type: 'ShowFrame' };
    const timelineData = buildDisplayList([
      { type: 'PlaceObject3', depth: 1, characterId: 1, filters }, done,
      { type: 'PlaceObject3', depth: 1, move: true }, done,
      { type: 'PlaceObject3', depth: 1, move: true, filters: [] }, done,
    ], symbols);
    const canvas = new Canvas();
    const sandbox = {
      document: { getElementById: () => null, createElement: () => new Canvas() },
      ctx: canvas.getContext(), loaded: { 1: { fixtureBitmap: true } },
      requestAnimationFrame: () => 1,
      STAGE_WIDTH: 64, STAGE_HEIGHT: 64, BACKGROUND: '#000', FRAME_RATE: 24,
    };
    const timeline = runInNewContext(`${SWFLIB_SOURCE}
      ${generateTimelineEngine(timelineData, {})}
      timeline;
    `, sandbox);
    const chain = [[10, 20, 30, 43], [15, 20, 30, 43], [34, 44, 64, 43], [240, 48, 12, 43],
      [0, 255, 0, 43], [0, 0, 255, 43], [1, 2, 3, 9]];
    timeline.render();
    expect(filterCalls.splice(0)).toEqual(chain);
    timeline.gotoAndStop(2);
    expect(filterCalls.splice(0)).toEqual(chain);
    timeline.gotoAndStop(3);
    expect(filterCalls).toEqual([]);
    expect(readbackHints).toHaveLength(chain.length * 2);
    expect(readbackHints.every(Boolean)).toBe(true);
    expect(canvas.ctx.willReadFrequently).toBe(false);
  });
});
