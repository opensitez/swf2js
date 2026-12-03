import { describe, expect, it, vi } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const swf = Uint8Array.of(0x43, 0x57, 0x53, 10, 8, 0, 0, 0);

function runtimeWithImage(Image, URL) {
  return new Function('Image', 'URL', `${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)(Image, URL);
}

function nextEvent(target, type) {
  return new Promise(resolve => target.addEventListener(type, resolve));
}

describe('Loader.loadBytes', () => {
  it('uses the compiled linkage until the payload changes and materializes original bytes only on demand', async () => {
    const decode = vi.fn(atob);
    const runtime = new Function('atob', `${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)(decode);
    const { ByteArray, Event, IOErrorEvent, Loader, MovieClip } = runtime.builtins;
    const factory = vi.fn(() => new MovieClip());
    const entry = runtime.registerCompiledSwf(Buffer.from(swf).toString('base64'), swf.length, swf[3], factory);
    class Payload extends ByteArray {}
    Payload.__swoofQualifiedName = 'sample.Embedded';
    runtime.setLinkedBinaryData([['sample.Embedded', entry]]);
    const original = new Payload();
    original.position = 3;
    const loader = new Loader();
    const info = loader.contentLoaderInfo;
    const complete = nextEvent(info, Event.COMPLETE);
    loader.loadBytes(original);
    await complete;
    expect(factory).toHaveBeenCalledOnce();
    expect(info.bytes.length).toBe(swf.length);
    expect(info.swfVersion).toBe(10);
    expect(original.position).toBe(3);
    expect(decode).not.toHaveBeenCalled();

    expect(original.readUnsignedByte()).toBe(10);
    expect(decode).toHaveBeenCalledOnce();
    const changed = new Payload();
    changed._getU8()[3] = 99;
    expect(info.bytes[3]).toBe(10);
    expect(new Payload()[3]).toBe(10);
    const error = nextEvent(info, IOErrorEvent.IO_ERROR);
    loader.loadBytes(changed);
    expect((await error).text).toMatch(/No compiled embedded SWF/);
    expect(factory).toHaveBeenCalledOnce();

    const copied = new ByteArray();
    copied.writeBytes(swf);
    const copiedComplete = nextEvent(info, Event.COMPLETE);
    loader.loadBytes(copied);
    await copiedComplete;
    expect(factory).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenCalledOnce();
  });

  it('attaches an exactly matched SWF and exposes its definitions in the requested domain', async () => {
    const runtime = runtimeWithImage();
    const { ApplicationDomain, ByteArray, Event, Loader, LoaderContext, MovieClip } = runtime.builtins;
    const main = ApplicationDomain.currentDomain;
    const child = new ApplicationDomain(main);
    const context = new LoaderContext(false, child);
    context.parameters = { level: '2' };
    const loader = new Loader();
    const info = loader.contentLoaderInfo;
    const events = [];
    info.addEventListener(Event.OPEN, () => events.push('open'));
    info.addEventListener(Event.INIT, () => events.push('init'));
    info.addEventListener(Event.COMPLETE, () => events.push('complete'));
    loader.addEventListener(Event.COMPLETE, () => events.push('loader complete'));

    const bytes = new ByteArray();
    bytes.writeBytes(swf);
    bytes.position = 3;
    class NestedSymbol extends MovieClip {}
    const registrationBytes = swf.slice();
    runtime.registerEmbeddedSwf(registrationBytes, ({ applicationDomain, loader: owner, loaderInfo }) => {
      expect(applicationDomain).toBe(child);
      expect(loaderInfo).toBe(info);
      expect(owner).toBe(loader);
      expect(loaderInfo.content).toBeNull();
      expect(loaderInfo.parameters).toEqual({ level: '2' });
      expect(loaderInfo.bytes._getU8()).toEqual(swf);
      expect(loaderInfo.bytesLoaded).toBe(0);
      expect(applicationDomain.getDefinition('flash.display.MovieClip')).toBe(MovieClip);
      applicationDomain._registerDefinition('nested.Symbol', NestedSymbol);
      return new NestedSymbol();
    });
    registrationBytes[3] = 99;

    const complete = nextEvent(info, Event.COMPLETE);
    loader.loadBytes(bytes, context);
    expect(loader.content).toBeNull();
    await complete;
    expect(events).toEqual(['open', 'init', 'complete', 'loader complete']);
    expect(loader.content).toBeInstanceOf(NestedSymbol);
    expect(loader.content.parent).toBe(loader);
    expect(loader.content.root).toBe(loader.content);
    expect(loader.content.loaderInfo).toBe(info);
    expect(loader.getChildAt(0)).toBe(loader.content);
    expect(info.bytesLoaded).toBe(swf.length);
    expect(info.swfVersion).toBe(10);
    expect(info.applicationDomain.getDefinition('nested::Symbol')).toBe(NestedSymbol);
    expect(main.hasDefinition('nested.Symbol')).toBe(false);
    expect(new ApplicationDomain(main).hasDefinition('nested.Symbol')).toBe(false);
    expect(bytes.position).toBe(3);
  });

  it('signals IO_ERROR for unmatched bytes and factories that fail', async () => {
    const runtime = runtimeWithImage();
    const { Event, IOErrorEvent, Loader } = runtime.builtins;
    const loader = new Loader();
    const info = loader.contentLoaderInfo;
    const complete = vi.fn();
    info.addEventListener(Event.COMPLETE, complete);
    runtime.registerEmbeddedSwf(swf, async () => { throw new Error('factory failed'); });

    const unmatched = swf.slice();
    unmatched[3]++;
    const missing = nextEvent(info, IOErrorEvent.IO_ERROR);
    loader.loadBytes(unmatched);
    expect((await missing).text).toMatch(/no compiled embedded SWF/i);
    const failed = nextEvent(info, IOErrorEvent.IO_ERROR);
    loader.loadBytes(swf);
    expect((await failed).text).toBe('factory failed');
    expect(complete).not.toHaveBeenCalled();
    expect(loader.content).toBeNull();
    expect(loader.numChildren).toBe(0);
  });

  it('uses the loading movie domain as the default parent and suppresses closed loads', async () => {
    const runtime = runtimeWithImage();
    const { ApplicationDomain, Event, IOErrorEvent, Loader, MovieClip } = runtime.builtins;
    const archive = new MovieClip();
    archive.root = archive;
    const enclosingDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
    archive.loaderInfo = { applicationDomain: enclosingDomain };
    const loader = new Loader();
    archive.addChild(loader);
    const info = loader.contentLoaderInfo;
    const finish = vi.fn();
    info.addEventListener(Event.COMPLETE, finish);
    info.addEventListener(IOErrorEvent.IO_ERROR, finish);
    let resolveFactory;
    runtime.registerEmbeddedSwf(swf, () => new Promise(resolve => { resolveFactory = resolve; }));

    loader.loadBytes(swf);
    expect(info.applicationDomain.parentDomain).toBe(enclosingDomain);
    await Promise.resolve();
    loader.close();
    const staleContent = new MovieClip();
    staleContent._swoofStopTimelineAudio = vi.fn();
    resolveFactory(staleContent);
    await new Promise(resolve => setImmediate(resolve));
    expect(staleContent._swoofStopTimelineAudio).toHaveBeenCalledOnce();
    expect(finish).not.toHaveBeenCalled();
    expect(loader.content).toBeNull();
  });

  it('honors the code-import option while leaving image loading available', async () => {
    const pendingImages = [];
    class Image {
      constructor() { pendingImages.push(this); this.naturalWidth = 2; this.naturalHeight = 5; }
    }
    const URL = { createObjectURL: vi.fn(() => 'blob:fixture'), revokeObjectURL: vi.fn() };
    const runtime = runtimeWithImage(Image, URL);
    const { Bitmap, Event, Loader, LoaderContext } = runtime.builtins;
    const context = new LoaderContext();
    context.allowLoadBytesCodeExecution = false;
    expect(context.allowCodeImport).toBe(false);
    const factory = vi.fn();
    runtime.registerEmbeddedSwf(swf, factory);
    const loader = new Loader();
    expect(() => loader.loadBytes(swf, context)).toThrow(/prohibits importing SWF code/);
    expect(factory).not.toHaveBeenCalled();

    const loaded = nextEvent(loader.contentLoaderInfo, Event.COMPLETE);
    loader.loadBytes(Uint8Array.of(0x89, 0x50), context);
    expect(pendingImages[0].src).toBe('blob:fixture');
    pendingImages[0].onload();
    await loaded;
    expect(loader.content).toBeInstanceOf(Bitmap);
    expect(loader.content.bitmapData.height).toBe(5);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fixture');

    loader.load({ url: 'image.png' });
    expect(pendingImages[1].src).toBe('image.png');
    pendingImages[1].onload();
    expect(loader.content.bitmapData._img).toBe(pendingImages[1]);
  });

  it('keeps linked byte data on the local constructor when names are shared across domains', () => {
    const runtime = runtimeWithImage();
    const { ByteArray } = runtime.builtins;
    class MainPayload extends ByteArray {}
    class ChildPayload extends ByteArray {}
    class OrdinarySubclass extends ChildPayload {}
    MainPayload.__swoofQualifiedName = ChildPayload.__swoofQualifiedName = 'assets.Payload';
    ChildPayload.__swoofBinaryData = 'AgM=';
    runtime.setLinkedBinaryData([['assets.Payload', Uint8Array.of(1)]]);

    const child = new ChildPayload();
    expect(new MainPayload()._getU8()).toEqual(Uint8Array.of(1));
    expect(child._getU8()).toEqual(Uint8Array.of(2, 3));
    expect(ChildPayload.__swoofBinaryData).toBeInstanceOf(Uint8Array);
    child[0] = 0;
    expect(new ChildPayload()._getU8()).toEqual(Uint8Array.of(2, 3));
    expect(new OrdinarySubclass().length).toBe(0);
  });
});
