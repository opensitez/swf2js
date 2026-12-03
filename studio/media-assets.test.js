import assert from 'node:assert/strict';
import test from 'node:test';
import { bitmapLayout } from './src/media-assets.js';
import { editSceneFrame, resizeScene } from './src/frame-editing.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { createHistory } from './src/history.js';

const assets = [
  { id: 'i', name: 'Picture', kind: 'image', data: 'data:image/png;base64,AQ==' },
  { id: 's', name: 'Sound', kind: 'audio', data: 'data:audio/wav;base64,AA==' },
];
const project = { stage: { width: 800, height: 450, frameRate: 24 }, assets, scenes: [{
  durationFrames: 10, elements: [{ type: 'bitmap', assetId: 'i', fit: 'cover' }],
  audioClips: [{ id: 'clip', assetId: 's', start: 2, end: 5, loop: true }],
}] };
const parse = raw => parseProjectJson(JSON.stringify(raw));
test('embedded assets round-trip and media references require the correct kind', () => {
  const parsed = parse(project);
  assert.deepEqual(parseProjectJson(serializeProject(parsed)), parsed);
  for (const edit of [
    p => p.assets.push(p.assets[0]), p => { p.assets[0].data = 'https://example.com/image.png'; },
    p => { p.scenes[0].elements[0].assetId = 's'; }, p => { p.scenes[0].audioClips[0].assetId = 'i'; },
    p => { p.scenes[0].audioClips[0].end = 20; }, p => { p.scenes[0].elements[0].fit = 'unknown'; },
  ]) {
    const raw = structuredClone(project); edit(raw); assert.throws(() => parse(raw));
  }
});
test('audio clips follow timeline frame edits including deleting the end or the entire clip', () => {
  const scene = parse(project).scenes[0];
  const clip = scene.audioClips[0];
  assert.throws(() => resizeScene(scene, 3), /audio clips/);
  editSceneFrame(scene, 2, true);
  assert.deepEqual([clip.start, clip.end], [2, 6]);
  editSceneFrame(scene, 6, false);
  assert.equal(clip.end, 5);
  clip.start = clip.end;
  editSceneFrame(scene, 5, false);
  assert.equal(scene.audioClips, undefined);
});
test('bitmap fit and crop preserve proportions and history shares immutable media bytes', () => {
  assert.deepEqual(bitmapLayout(100, 100, 80, 40, 'contain'), { scaleX: 1.25, scaleY: 1.25, x: -50, y: -25, width: 100, height: 50 });
  assert.deepEqual(bitmapLayout(100, 100, 80, 40, 'cover'), { scaleX: 2.5, scaleY: 2.5, x: -100, y: -50, width: 100, height: 100 });
  // A source rectangle shows exactly that part of the image, stretched to the box.
  assert.deepEqual(bitmapLayout(100, 50, 400, 300, 'contain', 50, 50, { x: 40, y: 20, width: 200, height: 100 }),
    { scaleX: 0.5, scaleY: 0.5, x: -70, y: -35, width: 100, height: 50 });
  const history = createHistory();
  history.record({ assets, scenes: [] }, {});
  history.record({ assets, scenes: [{}] }, {});
  const saved = history.move(-1).project;
  assert.equal(saved.assets[0], assets[0]);
  assert.notEqual(saved.assets, assets);
});
test('sounds keep their linkage name, and only sounds may have one', () => {
  const raw = structuredClone(project);
  raw.assets[1].linkage = 'Coin';
  const parsed = parse(raw);
  assert.equal(parsed.assets.find(asset => asset.id === 's').linkage, 'Coin');
  assert.equal(parseProjectJson(serializeProject(parsed)).assets.find(asset => asset.id === 's').linkage, 'Coin');
  for (const edit of [p => { p.assets[0].linkage = 'Picture'; }, p => { p.assets[1].linkage = ' '; }, p => { p.assets[1].linkage = 7; }]) {
    const bad = structuredClone(project); edit(bad); assert.throws(() => parse(bad), /linkage/);
  }
});
