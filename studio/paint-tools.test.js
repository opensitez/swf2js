import assert from 'node:assert/strict';
import test from 'node:test';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { buildDisplayList } from '../swf2js/transpiler/timeline/display-list.js';
import { exportProjectSwf } from './server/swf-export.js';
import { brushOutline, enclosedRegion } from './src/vector-cut.js';
import { gradientDrag } from './src/paint-tools.js';
import { regularPolygonPoints } from './src/vector-geometry.js';
import { parseProjectJson } from './src/project-io.js';
import { setPoseAtFrame } from './src/document-editing.js';
import { poseAt } from './src/model.js';

const project = elements => ({ stage: { width: 800, height: 450, frameRate: 12 }, scenes: [{ durationFrames: 4, elements }] });

test('the bucket finds a region enclosed by separate strokes only when the last gap closes', () => {
  const corners = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }];
  const strokes = corners.map((corner, i) => brushOutline([corner, corners[(i + 1) % corners.length]], 4)[0]);
  assert.equal(enclosedRegion(strokes, { x: 25, y: 25 }).length, 1);
  assert.deepEqual(enclosedRegion(strokes.slice(1), { x: 25, y: 25 }), []);
  assert.deepEqual(enclosedRegion(strokes, { x: 60, y: 25 }), []);
});

test('shape options respect existing keys, default stars, and validation', () => {
  const star = parseProjectJson(JSON.stringify(project([{ type: 'star', keyframes: [{frame:1}, {frame:3}] }]))).scenes[0].elements[0];
  setPoseAtFrame(star, 1, 'starPoints', 9);
  assert.equal(regularPolygonPoints('star', 100, 100, poseAt(star, 1)).length, 18);
  assert.equal(regularPolygonPoints('star', 100, 100, poseAt(star, 3)).length, 10);
  for (const bad of [{ type:'star', starPoints:3.5 }, { type:'star', starRadius:0 }, { type:'roundedRectangle', cornerRadius:-1 }]) {
    assert.throws(() => parseProjectJson(JSON.stringify(project([bad]))));
  }
});

test('gradient transform moves the center independently of its axes', () => {
  const element = { type:'rectangle' }, pose = { x:0, y:0, width:100, height:80, rotation:0, skew:0,
    scaleX:2, scaleY:1, gradient:{type:'radial', endColor:'#ffffff'} };
  const end = { x:60, y:10 };
  const gradient = gradientDrag(element, pose, {x:20,y:10}, end, false);
  assert.deepEqual([gradient.matrix.tx, gradient.matrix.ty, gradient.matrix.a], [.1,.125,.2]);
  const moved = gradientDrag(element, {...pose, gradient}, end, {x:100,y:30}, true);
  assert.ok(Math.abs(moved.matrix.tx-.3) < 1e-10);
  assert.deepEqual([moved.matrix.ty, moved.matrix.a], [.375,.2]);
});

test('SWF publishes distinct star geometry and the hole cut out of a painted fill', async () => {
  const erasures = brushOutline([{ x:0, y:0 }], 20);
  const document = project([{type:'star', starPoints:8, strokeWidth:0}, {type:'star', strokeWidth:0},
    {type:'rectangle', width:80, height:60, strokeWidth:0, erasures}]);
  const result = await exportProjectSwf(document);
  const diagnostic = new DiagnosticsCollector();
  const { doc } = await parse(result.bytes, diagnostic);
  const { tags, symbolTable } = decode(doc, diagnostic);
  const { characters, frames } = buildDisplayList(tags, symbolTable, diagnostic, {swfVersion: doc.header.version});
  const shapes = frames[0].places.map(place => characters[place.characterId].draws[0]);
  assert.equal(shapes.length, 3);
  assert.ok(shapes[0].path.length > shapes[1].path.length);
  assert.equal(shapes[2].path.filter(command => command[0] === 'M').length, 2);
  assert.deepEqual(diagnostic._items.filter(item => item.level !== 'info'), []);
});
