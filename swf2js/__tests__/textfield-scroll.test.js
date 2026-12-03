import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function makeContext() {
  const draws = [];
  return {
    draws, globalAlpha: 1, textAlign: 'left',
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
    beginPath() {}, rect() {}, clip() {}, fillRect() {}, strokeRect() {},
    measureText(text) { return { width: String(text).length * 10 }; },
    fillText(text, x, y) { draws.push({ text, x, y }); },
  };
}

describe('TextField scrolling', () => {
  it('starts painting at scrollV and clamps vertical scroll to available lines', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 100;
    field.height = 12;
    field.text = 'first\nsecond\nthird';
    field.scrollV = 2;
    const ctx = makeContext();

    runtime.renderDisplayTree(ctx, field);
    expect(ctx.draws[0]).toMatchObject({ text: 'second', y: 0 });
    expect(field.maxScrollV).toBe(3);
    expect(field.scrollV).toBe(2);

    field.scrollV = 99;
    runtime.renderDisplayTree(makeContext(), field);
    expect(field.scrollV).toBe(3);
  });

  it('applies horizontal scroll only when wrapping is disabled', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 50;
    field.height = 20;
    field.wordWrap = false;
    field.text = 'abcdefghij';
    field.scrollH = 15;
    const ctx = makeContext();

    runtime.renderDisplayTree(ctx, field);
    expect(field.maxScrollH).toBe(50);
    expect(ctx.draws[0]).toMatchObject({ text: 'abcdefghij', x: -15 });

    field.wordWrap = true;
    runtime.renderDisplayTree(makeContext(), field);
    expect(field.maxScrollH).toBe(0);
    expect(field.scrollH).toBe(0);
  });

  it('scrolls scrollH from mouseWheelHorizontal notches', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 50;
    field.height = 20;
    field.wordWrap = false;
    field.multiline = false;
    field.text = 'abcdefghij';
    runtime.renderDisplayTree(makeContext(), field);
    expect(field.maxScrollH).toBe(50);
    expect(runtime.scrollCanvasTextHorizontal(field, -1)).toBe(true);
    expect(field.scrollH).toBe(40);
    expect(runtime.scrollCanvasTextHorizontal(field, -1)).toBe(true);
    expect(field.scrollH).toBe(50);
    expect(runtime.scrollCanvasTextHorizontal(field, -1)).toBe(false);
    expect(runtime.scrollCanvasTextHorizontal(field, 1)).toBe(true);
    expect(field.scrollH).toBe(10);
    field.wordWrap = true;
    expect(runtime.scrollCanvasTextHorizontal(field, 1)).toBe(false);
  });
});
