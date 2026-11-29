import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('root LoaderInfo', () => {
  it('shares typed loader metadata with the document and its rooted descendants', () => {
    const { builtins: { ApplicationDomain, LoaderInfo, MovieClip, Sprite }, stage } = makeRuntime();
    const info = stage.loaderInfo;
    const stageChild = stage.addChild(new Sprite());
    expect(stage.root).toBe(stage);
    expect(stageChild.loaderInfo).toBe(info);
    const main = new MovieClip();
    main.loaderInfo = info;
    main.root = main;
    stage.addChild(main);
    const child = main.addChild(new Sprite());
    info._configureRootLoad({ width: 720, height: 480, frameRate: 30, swfVersion: 10, bytesTotal: 0x12345678 });

    expect(info).toBeInstanceOf(LoaderInfo);
    expect(LoaderInfo(info)).toBe(info);
    expect(main.loaderInfo).toBe(info);
    expect(child.loaderInfo).toBe(info);
    expect(child.root.loaderInfo).toBe(info);
    expect(main.removeChild(child).loaderInfo).toBeNull();
    expect(info).toMatchObject({
      width: 720, height: 480, frameRate: 30, swfVersion: 10,
      bytesLoaded: 0, bytesTotal: 0x12345678, applicationDomain: ApplicationDomain.currentDomain,
    });
    expect(Array.from(info.bytes._getU8())).toEqual([70, 87, 83, 10, 0x78, 0x56, 0x34, 0x12]);
    expect(info.bytes.position).toBe(0);
    expect(main.getBytesLoaded()).toBe(0);
    expect(main.getBytesTotal()).toBe(0x12345678);
    info._completeRootLoad(main);
    expect(main.getBytesLoaded()).toBe(0x12345678);
  });

  it('sends typed final progress, initialization and completion once with ready content', () => {
    const { builtins: { Event, MovieClip, ProgressEvent }, stage } = makeRuntime();
    const info = stage.loaderInfo;
    const main = new MovieClip();
    info._configureRootLoad({ width: 1, height: 1, frameRate: 24, bytesTotal: 0x80000000 });
    const received = [];
    const record = (event) => received.push({ type: event.type, target: event.target, content: info.content, event: event.clone() });
    info.addEventListener(ProgressEvent.PROGRESS, record);
    info.addEventListener(Event.INIT, record);
    info.addEventListener(Event.COMPLETE, record);
    info._completeRootLoad(main);
    info._completeRootLoad(main);

    expect(received.map(({ type }) => type)).toEqual([ProgressEvent.PROGRESS, Event.INIT, Event.COMPLETE]);
    expect(received.every(({ target, content }) => target === info && content === main)).toBe(true);
    expect(received[0].event).toBeInstanceOf(ProgressEvent);
    expect(received[0].event).toMatchObject({ bytesLoaded: 0x80000000, bytesTotal: 0x80000000 });
    expect(info.bytesLoaded).toBe(info.bytesTotal);
  });

  it('reports the compiled AVM1 root and nested sprite byte lengths', () => {
    const sprite = decodeTag({
      code: TAG.DefineSprite,
      data: Uint8Array.of(7, 0, 1, 0, 0x40, 0, 0, 0),
    });
    const symbols = new SymbolTable();
    symbols.set(7, sprite);
    const { characters } = buildDisplayList([{ type: 'ShowFrame' }], symbols);
    const getCounts = new Function('CHARACTERS', '__swoof_root', `${AVM1_RUNTIME_STUB}
      const sprite = _clip(7);
      const empty = createMovieClip('empty');
      return [root, sprite, empty].map(clip => [clip.getBytesLoaded(), clip.getBytesTotal(), clip.framesLoaded]);
    `);
    expect(getCounts(characters, { _swoofSourceBytes: 40000, totalFrames: 300 })).toEqual([
      [40000, 40000, 300], [4, 4, 1], [0, 0, 1],
    ]);
  });
});
