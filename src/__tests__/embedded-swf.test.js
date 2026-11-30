import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { emit } from '../emitter/bundle-emitter.js';
import { precompileEmbeddedSwfs } from '../emitter/embedded-swf.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('embedded SWF bundle factories', () => {
  it('ignores non-SWF payloads and reports broken embedded files without rejecting the parent', async () => {
    const symbols = new SymbolTable();
    symbols.set(12, { type: 'DefineBinaryData', rawData: Uint8Array.of(1, 2, 3) });
    symbols.set(19, { type: 'DefineBinaryData', rawData: Uint8Array.of(0x43, 0x57, 0x53, 10, 8, 0, 0, 0) });
    const diagnostics = new DiagnosticsCollector();
    expect(await precompileEmbeddedSwfs(symbols, diagnostics)).toEqual([]);
    expect(diagnostics.hasErrors()).toBe(false);
    expect(diagnostics.warnings()).toMatchObject([
      { stage: 'parse', context: { embeddedCharacterPath: [19] } },
    ]);
  });

  it.each([false, true])('boots the Age of War 2 preloader through compiled children (omit bytes %s)', async omitEmbeddedSwfBytes => {
    const fixture = 'archive/Swf/age-of-war-2.swf';
    const { doc, diagnostics } = await parse(new Uint8Array(readFileSync(fixture)));
    const { tags, symbolTable } = decode(doc, diagnostics);
    const actionScript = transpileActionScript(tags, diagnostics, { sharedAvm2Runtime: true });
    const embeddedSwfs = await precompileEmbeddedSwfs(symbolTable, diagnostics);
    expect(embeddedSwfs).toHaveLength(30);

    const output = mkdtempSync(join(tmpdir(), 'swoof-embedded-'));
    try {
      const sidecar = join(output, 'age-of-war-2', 'binary-data.js');
      if (omitEmbeddedSwfBytes) {
        mkdirSync(join(output, 'age-of-war-2'));
        writeFileSync(sidecar, 'stale output from a regular export');
      }
      const bundle = emit({ header: doc.header, tags, symbolTable, actionScript, embeddedSwfs },
        fixture, output, diagnostics, { externalTimelineData: true, omitEmbeddedSwfBytes });
      expect(existsSync(sidecar)).toBe(!omitEmbeddedSwfBytes);
      expect(readFileSync(bundle.htmlPath, 'utf8').includes('src="binary-data.js"')).toBe(!omitEmbeddedSwfBytes);
      const canvasOps = [];
      const loadedScripts = [];
      const stagedCanvases = [];
      const decodedPayloads = [];
      let context, boot;
      const canvasContext = new Proxy({
        clearRect(...args) { canvasOps.push(args); },
        drawImage(image) { stagedCanvases.push(image); },
        measureText() { return { width: 0 }; },
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
      }, { get(target, key) { return key in target ? target[key] : () => {}; } });
      const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        atob(value) { decodedPayloads.push(value.length); return atob(value); },
        setTimeout, clearTimeout, canvasContext,
        addEventListener(type, handler) { if (type === 'load') boot = handler; },
        removeEventListener() {}, requestAnimationFrame() { return 1; },
        document: {
          getElementById() { return null; },
          createElement(tag) {
            if (tag === 'script') return { remove() {} };
            return { getContext() { return canvasContext; }, style: {} };
          },
          head: {
            appendChild(script) {
              loadedScripts.push(script.src);
              sandbox.document.currentScript = script;
              try {
                runInContext(readFileSync(join(bundle.bundleDir, script.src), 'utf8'), context);
              } finally {
                sandbox.document.currentScript = null;
              }
              script.onload();
            },
          },
        },
        Image: class {
          width = 1;
          height = 1;
          set src(value) { this.onload(); }
        },
        Path2D: class {
          moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} closePath() {}
        },
      };
      sandbox.window = sandbox;
      context = createContext(sandbox);
      const sharedRuntime = readFileSync(bundle.swflibPath, 'utf8');
      const preloaderPath = 'assets/preloader/preloader.js';
      const childSource = readFileSync(join(bundle.bundleDir, preloaderPath), 'utf8');
      expect(readFileSync(join(bundle.bundleDir, 'assets/backgrounds/backgrounds.js'), 'utf8'))
        .toContain('document.currentScript._swoofMovieFactory');
      expect(sharedRuntime).toContain('function createEmbeddedMovieRuntime(');
      expect(childSource).toContain('__swoof_swflib.createEmbeddedMovieRuntime(');
      expect(childSource).not.toContain('function MovieDomain(');
      expect(childSource).not.toContain('function bindConstructingDocument(instance)');
      runInContext(sharedRuntime, context);
      runInContext(readFileSync(bundle.timelineDataPath, 'utf8'), context);
      if (bundle.binaryDataPath) runInContext(readFileSync(bundle.binaryDataPath, 'utf8'), context);
      const rootJs = readFileSync(bundle.jsPath, 'utf8');
      expect(rootJs).not.toContain(Buffer.from(embeddedSwfs[0].bytes).toString('base64'));
      runInContext(rootJs, context);
      expect(sandbox.__swoofBinaryData).toBeUndefined();
      expect(decodedPayloads).toEqual([]);
      const result = await runInContext(`
        (async function () {
          const hostDomain = ApplicationDomain.currentDomain;
          const Payload = hostDomain.getDefinition('net.louissi.Alpha1.Screens.Preloader_PRELOADER_SWF_dataClass');
          function load() {
            return new Promise(function (resolve, reject) {
              const loader = new Loader();
              const info = loader.contentLoaderInfo;
              const events = [];
              info.addEventListener('ioError', function (event) { reject(new Error(event.text)); });
              info.addEventListener('init', function () { events.push('init'); });
              info.addEventListener('complete', function () {
                events.push('complete');
                __swoof_swflib.renderDisplayTree(canvasContext, loader.content, 0);
                resolve({ loader: loader, result: {
                  events: events,
                  owned: loader.content instanceof MovieClip && loader.content.parent === loader,
                  reflection: swoof.utils.getDefinitionByName('flash.display::Loader') === Loader,
                  domainIsolated: !hostDomain.hasDefinition('preloader_fla.MainTimeline') &&
                    info.applicationDomain.getDefinition('preloader_fla.MainTimeline') === loader.content.constructor,
                  metadata: [info.width, info.height, info.frameRate, loader.content.totalFrames],
                  constructor: loader.content.constructor.__swoofQualifiedName,
                  artworkInDisplayList: loader.content._children.some(function (child) {
                    return child.bitmapData && child.bitmapData._img === loader.content._swoofTimelineCanvas;
                  }),
                  qualifiedNames: [
                    swoof.utils.getQualifiedClassName(loader.content),
                    swoof.utils.getQualifiedClassName(loader.content.constructor),
                    swoof.utils.getQualifiedClassName(new Loader()),
                    swoof.utils.getQualifiedClassName('preloader'),
                    swoof.utils.getQualifiedClassName(30),
                    swoof.utils.getQualifiedClassName(null),
                  ],
                } });
              });
              loader.loadBytes(new Payload());
            });
          }
          const first = await load();
          const second = await load();
          first.result.independent = first.loader.content !== second.loader.content &&
            first.loader.content._swoofTimeline !== second.loader.content._swoofTimeline &&
            first.loader.content.constructor !== second.loader.content.constructor &&
            first.loader.contentLoaderInfo.applicationDomain !== second.loader.contentLoaderInfo.applicationDomain;
          return first.result;
        })()
      `, context);
      expect(result).toEqual({
        events: ['init', 'complete'],
        owned: true,
        independent: true,
        domainIsolated: true,
        reflection: true,
        metadata: [720, 480, 30, 1],
        constructor: 'preloader_fla.MainTimeline',
        artworkInDisplayList: false,
        qualifiedNames: [
          'preloader_fla::MainTimeline', 'preloader_fla::MainTimeline', 'flash.display::Loader',
          'String', 'int', 'null',
        ],
      });
      const realBoot = runInContext(`
        new Promise(function (resolve, reject) {
          const loadBytes = Loader.prototype.loadBytes;
          Loader.prototype.loadBytes = function (bytes, context) {
            const info = this.contentLoaderInfo;
            info.addEventListener('ioError', function (event) { reject(new Error(event.text)); });
            info.addEventListener('complete', function () {
              resolve([window.__swoof.main.constructor.__swoofQualifiedName, info.content.constructor.__swoofQualifiedName]);
            });
            return loadBytes.call(this, bytes, context);
          };
        })
      `, context);
      boot();
      expect(await realBoot).toEqual(['net.louissi.Alpha1.EngineStart', 'preloader_fla.MainTimeline']);
      expect(loadedScripts).toEqual([preloaderPath]);
      expect(decodedPayloads).toEqual([]);
      expect(canvasOps).toContainEqual([0, 0, 720, 480]);
      expect(stagedCanvases.some(canvas => canvas.width === 720 && canvas.height === 480)).toBe(true);
      expect(diagnostics.hasErrors()).toBe(false);
      if (omitEmbeddedSwfBytes) {
        expect(() => runInContext(`
          const type = ApplicationDomain.currentDomain.getDefinition('net.louissi.Alpha1.Screens.Preloader_PRELOADER_SWF_dataClass');
          new type().readUnsignedByte();
        `, context)).toThrow('This export omits original embedded SWF bytes');
      }
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });
});
