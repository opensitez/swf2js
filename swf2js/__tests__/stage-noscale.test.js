import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const oldDocument = globalThis.document;
const oldWindow = globalThis.window;
afterEach(() => {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldWindow === undefined) delete globalThis.window;
  else globalThis.window = oldWindow;
});

describe('Stage noScale layout', () => {
  it('resizes the backing canvas and logical stage to the viewport, then restores authored size', () => {
    const canvas = {
      width: 640, height: 480, style: {}, addEventListener() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: canvas.width, height: canvas.height }; },
    };
    const wrapper = { style: {} };
    let onResize;
    globalThis.document = {
      body: { style: {} },
      getElementById(id) { return id === 'stage' ? canvas : id === 'stage-wrap' ? wrapper : null; },
    };
    globalThis.window = {
      innerWidth: 900,
      innerHeight: 700,
      addEventListener(type, listener) { if (type === 'resize') onResize = listener; },
    };

    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { stage } = runtime;
    stage.scaleMode = 'noScale';
    expect([canvas.width, canvas.height, stage.stageWidth, stage.stageHeight]).toEqual([900, 700, 900, 700]);
    expect([wrapper.style.width, wrapper.style.height]).toEqual(['900px', '700px']);

    window.innerWidth = 1024;
    window.innerHeight = 768;
    onResize();
    expect([canvas.width, canvas.height, stage.stageWidth, stage.stageHeight]).toEqual([1024, 768, 1024, 768]);

    stage.scaleMode = 'showAll';
    expect([canvas.width, canvas.height, stage.stageWidth, stage.stageHeight]).toEqual([640, 480, 640, 480]);
  });
});
