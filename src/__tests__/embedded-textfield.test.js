import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { embeddedSwfFactorySource } from '../emitter/embedded-swf.js';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { AVM2_RUNTIME_BOOTSTRAP } from '../runtime/avm2-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

const header = version => Uint8Array.of(0x46, 0x57, 0x53, version, 8, 0, 0, 0);

function textMovie(version, outlineX, advance) {
  const timelineJs = generateTimelineEngine({ frames: [{}], characters: {
    1: {
      type: 'font', name: 'Shared Face', version: 2, codes: [65, 66],
      glyphs: [outlineX, outlineX + 1].map(x => ({ path: [['M', x, 0], ['L', x, -100], ['Z']] })),
      layout: { advances: [advance, advance], ascent: 896, descent: 128, kerning: [] },
    },
  } }, { embedded: true, sharedFactory: true });
  return embeddedSwfFactorySource({
    stageW: 100, stageH: 50, frameRate: 24, swfVersion: version, sourceBytes: 8,
    assetManifest: [], exportAssets: [], linkedBinaryData: [], symbolClasses: [{ id: 0, name: 'fixture.EmbeddedText' }],
    timelineJs,
    actionScriptJs: `${AVM2_RUNTIME_BOOTSTRAP}
      class EmbeddedText extends _getlex('flash.display.MovieClip') {
        constructor() {
          super();
          const Field = _getlex('flash.text.TextField');
          const field = this.field = _avm2Construct(Field, []);
          field.embedFonts = true;
          field.defaultTextFormat.font = 'Shared Face';
          field.defaultTextFormat.size = 16;
          field.htmlText = '<font face="Shared Face" letterSpacing="2">AB</font>';
          this.ownedWidthBeforeAttach = field.textWidth;
          this.reflectedField = globalThis.flash.utils.getDefinitionByName('flash.text::TextField');
          this.addChild(field);
        }
      }
      EmbeddedText.__swoofQualifiedName = 'fixture.EmbeddedText';
      _classes['fixture.EmbeddedText'] = EmbeddedText;
    `,
  });
}

it('uses a child movie’s own embedded outlines for script-created fields across reparenting', async () => {
  const paths = [], deviceText = [];
  let localX = 0;
  const ctx = new Proxy({
    globalAlpha: 1,
    translate(x) { localX = x; },
    fill(path) { paths.push([path.outlineX, localX]); },
    fillText(text) { deviceText.push(text); },
    measureText(text) { return { width: text.length * 7 }; },
  }, { get: (target, key) => target[key] ?? (() => {}) });
  const sandbox = {
    atob, setTimeout, clearTimeout,
    Path2D: class { moveTo(x) { this.outlineX = x; } lineTo() {} closePath() {} },
    requestAnimationFrame: () => 1, addEventListener() {},
    document: {
      readyState: 'complete', getElementById: () => null,
      createElement: () => ({ getContext: () => ctx }),
    },
  };
  sandbox.window = sandbox;
  const registrations = [[10, 100, 512], [11, 200, 768]].map(([version, outlineX, advance]) => `
    __swoof_swflib.registerCompiledSwf(${JSON.stringify(Buffer.from(header(version)).toString('base64'))}, 8, ${version},
      environment => (${textMovie(version, outlineX, advance)})(environment, () => Promise.resolve(), () => null));
  `);
  const runtime = runInNewContext(`${SWFLIB_SOURCE}
    __swoof_swflib.createEmbeddedMovieRuntime = ${createEmbeddedMovieRuntime};
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
    ${registrations.join('\n')}
    __swoof_swflib;
  `, sandbox);
  const { ByteArray, Loader, TextField } = runtime.builtins;

  async function load(version) {
    const loader = new Loader();
    const ready = new Promise((resolve, reject) => {
      loader.contentLoaderInfo.addEventListener('complete', resolve);
      loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
    });
    const bytes = new ByteArray();
    for (const byte of header(version)) bytes.writeByte(byte);
    loader.loadBytes(bytes);
    await ready;
    return loader.content;
  }

  const first = await load(10), second = await load(11);
  expect([first.ownedWidthBeforeAttach, second.ownedWidthBeforeAttach]).toEqual([20, 28]);
  expect(first.field).toBeInstanceOf(TextField);
  expect(first.reflectedField).toBe(first.field.constructor);
  expect(first.field).toBeInstanceOf(second.reflectedField);
  expect(runtime.packages.utils.getQualifiedClassName(first.field)).toBe('flash.text::TextField');

  second.addChild(first.field);
  paths.length = deviceText.length = 0;
  runtime.renderDisplayTree(ctx, first.field);
  runtime.renderDisplayTree(ctx, second.field);
  expect(paths).toEqual([[100, 0], [101, 10], [200, 0], [201, 14]]);
  expect(deviceText).toEqual([]);

  first.field.embedFonts = false;
  runtime.renderDisplayTree(ctx, first.field);
  expect(deviceText).toEqual(['A', 'B']);
});
