import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, hitTestButtonGeometry } from '../transpiler/timeline/timeline-codegen.js';

const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const buttonId = 9;
const positiveScale = { a: 2, b: 0, c: 0, d: 3, tx: 40, ty: 60 };
const rotated = { a: 1, b: 1, c: -1, d: 1, tx: 0, ty: 0 };
const tooSmall = { a: 0.1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const bytes = s => s.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2));
const signed = (value, width = 11) => (value & ((1 << width) - 1)).toString(2).padStart(width, '0');
const rect = values => bytes('01011' + values.map(value => signed(value)).join(''));

function shape(id, x, y, w, h, color) {
  function edge(vertical, value) {
    return '11' + signed(9, 4) + '0' + Number(vertical) + signed(value);
  }
  const records = '00010101011' + signed(x) + signed(y) + '1'
    + edge(false, w) + edge(true, h) + edge(false, -w) + edge(true, -h) + '000000';
  return decodeTag({ code: TAG.DefineShape, data: Uint8Array.of(
    id, 0, ...rect([x, x + w, y, y + h]), 1, 0, ...color, 0, 0x10, ...bytes(records),
  ) });
}
function model(version) {
  const symbols = new SymbolTable();
  for (const geometry of [
    shape(1, 0, 0, 600, 400, [255, 0, 0]),
    shape(2, 0, 0, 640, 440, [0, 255, 0]),
    shape(3, 0, 0, 600, 400, [0, 0, 255]),
    shape(4, 20, 20, 40, 20, [255, 0, 255]),
    shape(5, 0, 0, 40, 40, [255, 255, 0]),
  ]) symbols.set(geometry.characterId, geometry);
  symbols.set(6, { type: 'Sprite', characterId: 6, frameCount: 1, tags: [
    { code: TAG.PlaceObject2, data: Uint8Array.of(0x06, 1, 0, 5, 0, 0) },
    { code: TAG.ShowFrame, data: new Uint8Array() },
  ] });
  const buttonRecords = [[1, 1, 1], [2, 2, 1], [4, 3, 1], [8, 4, 1], [7, 6, 2]];
  const taggedButton = decodeTag({
    code: version === 1 ? TAG.DefineButton : TAG.DefineButton2,
    data: Uint8Array.of(
      buttonId, 0, ...(version === 2 ? [0, 0, 0] : []),
      ...buttonRecords.flatMap(([flags, id, depth]) => [flags, id, 0, depth, 0, 0, ...(version === 2 ? [0] : [])]),
      0, ...(version === 1 ? [0] : []),
    ),
  });
  symbols.set(buttonId, taggedButton);
  const grid = decodeTag({ code: TAG.DefineScalingGrid,
    data: Uint8Array.of(buttonId, 0, ...rect([80, 520, 60, 340])) });
  const { characters } = buildDisplayList([grid], symbols);
  expect(characters[buttonId].scalingGrid).toEqual({ x: 4, y: 3, w: 22, h: 14 });
  expect(characters[buttonId].buttonHitStates.map(record => record.characterId)).toEqual([4]);
  expect(characters[1].draws).toHaveLength(1);
  return characters;
}

function renderer(characters, localMatrix, nested) {
  const place = { depth: 1, characterId: buttonId, matrix: localMatrix };
  const parentMatrix = { a: 0, b: 2, c: -3, d: 0, tx: 200, ty: 400 };
  const frames = [{ places: [nested ? { depth: 1, characterId: 10, matrix: parentMatrix } : place] }];
  if (nested) characters = { ...characters, 10: { type: 'sprite', frames: [{ places: [place] }] } };
  const engine = generateTimelineEngine({ frames, characters }, { frameCount: 1 });
  const paths = [], clips = [], stack = [];
  let transform, rect;
  const context = {
    globalAlpha: 1, setTransform(...matrix) { transform = matrix; },
    save() { stack.push(transform); }, restore() { transform = stack.pop(); },
    beginPath() {}, rect(...coords) { rect = coords; }, clip() { clips.push({ rect, transform }); },
    fillRect() {}, fill() { paths.push({ color: this.fillStyle, transform }); },
  };
  class Path2D { moveTo() {} lineTo() {} closePath() {} }
  const render = new Function('ctx', 'Path2D', `
    var BACKGROUND = '#000', STAGE_WIDTH = 256, STAGE_HEIGHT = 256, loaded = {};
    ${engine}
    timeline.render();
    var item = _overlayItems.find(item => item.characterId === ${buttonId});
    return state => {
      _buttonPointerStates[item.stateKey] = state;
      timeline.render();
    };
  `)(context, Path2D);
  return state => {
    paths.length = 0; clips.length = 0;
    render(state);
    return { clips: clips.slice(), paths: paths.slice() };
  };
}

describe('DefineScalingGrid on authored buttons', () => {
  it.each([1, 2])('resizes DefineButton version %i visual states in the parent basis', version => {
    const characters = model(version);
    for (const nested of [false, true]) {
      const render = renderer(characters, positiveScale, nested);
      for (const [state, color] of [['up', '#ff0000'], ['over', '#00ff00'], ['down', '#0000ff']]) {
        const { clips, paths } = render(state);
        expect(clips).toHaveLength(9);
        expect(clips[0]).toEqual({
          rect: [0, 0, 4, 3],
          transform: nested ? [0, 2, -3, 0, 1, 24] : [1, 0, 0, 1, 2, 3],
        });
        expect(clips[8].rect).toEqual(state === 'over' ? [26, 17, 6, 5] : [26, 17, 4, 3]);
        expect(paths.slice(0, 9).map(path => path.color)).toEqual(Array(9).fill(color));
        expect(paths[9]).toEqual({ color: '#ffff00', transform: nested ? [0, 4, -9, 0, 1, 24] : [2, 0, 0, 3, 2, 3] });
        expect(paths).toHaveLength(10);
      }
    }

    // The dedicated hit record defines interaction separately from the state artwork.
    const hitMatrix = { ...identity, a: 2 };
    expect(hitTestButtonGeometry(characters, buttonId, hitMatrix, 1.5, 1.5, {})).toBe(false);
    expect(hitTestButtonGeometry(characters, buttonId, hitMatrix, 5, 1.5, {})).toBe(true);
  });

  it('uses ordinary scaling if the button rotates or shrinks below its corner sizes', () => {
    const characters = model(2);
    for (const transform of [rotated, tooSmall]) {
      const { clips, paths } = renderer(characters, transform, false)('up');
      expect(clips).toEqual([]);
      expect(paths.map(path => path.color)).toEqual(['#ff0000', '#ffff00']);
    }
  });
});
