import { describe, expect, it } from 'vitest';
import { decodeShape } from '../decoder/shape-decoder.js';
import { generateTimelineEngine, unequalStrokeCaps } from '../transpiler/timeline/timeline-codegen.js';

function bitsToBytes(bits) {
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8).padEnd(8, '0'), 2));
  }
  return bytes;
}

function zeroRect() {
  // RECT with Nbits=1 and all four signed values set to zero.
  return [0x08, 0x00];
}

function defineShape4LineStyle2(noHScale, noVScale, { noClose = true, edges = '11000010100' } = {}) {
  const body = [1, 0, ...zeroRect(), ...zeroRect(), 0x01, 0, 1];
  // One 2px line. Start/end cap square, miter join, fill style enabled,
  // directional scaling flags, pixel hinting and noClose enabled.
  body.push(40, 0);
  const lineFlags = ['10', '10', '1', +noHScale, +noVScale, '1', '00000', +noClose, '10'].join('');
  body.push(...bitsToBytes(lineFlags));
  body.push(0x80, 0x02); // miter limit 640/256 = 2.5
  body.push(0, 255, 32, 16, 255); // solid RGBA fill
  body.push(0x01); // NumFillBits=0, NumLineBits=1
  // Set line style 1, then a short straight edge.
  body.push(...bitsToBytes('0010001' + edges + '000000'));
  return new Uint8Array(body);
}

const signed6 = value => (value & 63).toString(2).padStart(6, '0');
const edge = (vertical, length) => '1101000' + Number(vertical) + signed6(length);
const moveTo = (x, y) => '00000100110' + signed6(x) + signed6(y);

describe('DefineShape4 LineStyle2', () => {
  it.each([[true, false], [false, true]])(
    'preserves cap, join, miter, fill, and independent %s/%s scaling flags',
    (noHScale, noVScale) => {
      const shape = decodeShape(defineShape4LineStyle2(noHScale, noVScale), 4);
      expect(shape.draws).toHaveLength(1);
      expect(shape.draws[0].stroke).toMatchObject({
        width: 2,
        color: '#ff2010',
        fill: { type: 'solid', color: '#ff2010' },
        startCap: 2,
        endCap: 2,
        joinStyle: 2,
        miterLimit: 2.5,
        noHScale,
        noVScale,
        pixelHinting: true,
        noClose: true,
      });
    });

  it.each([false, true])('keeps caps at a MoveTo even when consecutive runs meet (NoClose %s)', noClose => {
    const edges = edge(false, 20) + moveTo(20, 0) + edge(true, 20);
    const shape = decodeShape(defineShape4LineStyle2(false, false, { noClose, edges }), 4);
    expect(shape.draws[0].path).toEqual([['M', 0, 0], ['L', 1, 0], ['M', 1, 0], ['L', 1, 1]]);
  });

  it('closes only when the last edge of the stroke returns to its start', () => {
    const returningEdges = edge(false, 20) + edge(false, -20);
    const open = decodeShape(defineShape4LineStyle2(false, false, {
      noClose: false, edges: returningEdges + edge(true, 20),
    }), 4);
    const closed = decodeShape(defineShape4LineStyle2(false, false, {
      noClose: false, edges: returningEdges,
    }), 4);
    const capped = decodeShape(defineShape4LineStyle2(false, false, { edges: returningEdges }), 4);
    const edges = [['M', 0, 0], ['L', 1, 0], ['L', 0, 0]];
    expect(open.draws[0].path).toEqual([...edges, ['L', 0, 1]]);
    expect(closed.draws[0].path).toEqual([...edges, ['Z']]);
    expect(capped.draws[0].path).toEqual(edges);
  });

  it('emits Canvas mappings for SWF LineStyle2 caps, joins, miter, and fill', () => {
    const engine = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 24, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#fff',
    });
    expect(engine).toContain("fillStyleFor(ctx, strokePlan.fill)");
    expect(engine).toContain("startCap === 2 ? 'square'");
    expect(engine).toContain("d.stroke.joinStyle === 1 ? 'bevel' : 'miter'");
    expect(engine).toContain('ctx.miterLimit = d.stroke.miterLimit');
  });

  it('uses decoded bitmap smoothing flags for fills and line fills', () => {
    const layout = [
      { fill: { type: 'bitmap', bitmapId: 7, smoothed: true } },
      { stroke: { width: 1, fill: { type: 'bitmap', bitmapId: 7, smoothed: false } } },
      { stroke: { width: 1, fill: { type: 'bitmap', bitmapId: 7, smoothed: true } } },
    ].map(styles => ({ path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['Z']], ...styles }));
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 1 }] }],
      characters: { 1: { type: 'shape', draws: layout } },
    }, { frameCount: 1 });
    const smoothing = [];
    const ctx = {
      imageSmoothingEnabled: true,
      save() {}, restore() {}, fillRect() {}, setTransform() {},
      createPattern() { return {}; },
      fill() { smoothing.push(this.imageSmoothingEnabled); },
      stroke() { smoothing.push(this.imageSmoothingEnabled); },
    };
    const runtime = { stage: { quality: 'high' } };
    class Path2D { moveTo() {} lineTo() {} closePath() {} }
    const render = new Function('ctx', 'Path2D', '__swoof_swflib', `
      var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 24;
      var loaded = { 7: {} };
      ${engine}
      return () => timeline.render();
    `)(ctx, Path2D, runtime);
    render();
    runtime.stage.quality = 'low';
    render();
    expect(smoothing).toEqual([true, false, true, false, false, false]);
  });

  it('draws separate outward square and round caps on open strokes', () => {
    class RecordedPath {
      lines = [];
      arcs = [];
      moveTo() {}
      lineTo(...point) { this.lines.push(point); }
      arc(...curve) { this.arcs.push(curve); }
      closePath() {}
    }
    const build = new Function('Path2D', `return (${unequalStrokeCaps.toString()})`)(RecordedPath);
    const line = [['M', 0, 0], ['L', 10, 0]];
    const caps = build(line, 2, 0, 1);
    expect(caps.lines).toEqual([[-1, 1], [-1, -1], [0, -1]]);
    expect(caps.arcs).toEqual([[10, 0, 1, -Math.PI / 2, Math.PI / 2]]);
    expect(build([...line, ['Z']], 2, 0, 1)).toBeNull();
    expect(build(line, 2, 2, 1)).toBeNull();
  });
});
