import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  nextIdSequenceForProject,
  parseProjectJson,
  serializeProject,
  validateButtonAction,
} from './src/project-io.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sampleProject() {
  return {
    stage: {
      width: 960,
      height: 540,
      frameRate: 30,
      background: '#121a24',
    },
    scenes: [
      {
        id: 'scene-1',
        name: 'Intro',
        loop: true,
        layers: [{ id: 'layer-3', name: 'Labels', visible: true, locked: false, order: 0 }],
        durationFrames: 90,
        startFrame: 1,
        elements: [
          {
            id: 'element-2',
            layerId: 'layer-3',
            name: 'Hero Box',
            type: 'rectangle',
            x: 120,
            y: 200,
            width: 140,
            height: 90,
            scaleX: 1,
            scaleY: 1,
            rotation: 15,
            skew: 0,
            opacity: 0.9,
            fill: '#56d4ad',
            stroke: '#e8f3ef',
            strokeWidth: 2,
            text: '',
            fontFamily: 'Arial',
            fontSize: 32,
            textColor: '#f4f6fb',
            textAlign: 'center',
            bold: false,
            buttonAction: { trigger: 'click', type: 'gotoScene', target: 'scene-12' },
            keyframes: [
              {
                frame: 1,
                x: 120,
                y: 200,
                width: 140,
                height: 90,
                scaleX: 1,
                scaleY: 1,
                rotation: 15,
                skew: 0,
                opacity: 0.9,
                tween: 'easeInOut',
              },
              {
                frame: 45,
                x: 480,
                y: 200,
                width: 160,
                height: 90,
                scaleX: 1.2,
                scaleY: 1.2,
                rotation: 90,
                skew: 5,
                opacity: 1,
                tween: 'hold',
              },
            ],
          },
          {
            id: 'element-5',
            layerId: 'layer-3',
            name: 'Headline',
            inputText: true,
            type: 'text',
            x: 480,
            y: 90,
            width: 300,
            height: 64,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            skew: 0,
            opacity: 1,
            fill: '#f4f6fb',
            stroke: '#f4f6fb',
            strokeWidth: 0,
            text: 'Hello Swoof',
            fontFamily: 'Georgia',
            fontSize: 36,
            textColor: '#ffffff',
            textAlign: 'left',
            bold: true,
            buttonAction: null,
            keyframes: [
              {
                frame: 1,
                x: 480,
                y: 90,
                width: 300,
                height: 64,
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
                skew: 0,
                opacity: 1,
                tween: 'linear',
              },
            ],
          },
          {
            id: 'element-9',
            layerId: 'layer-3',
            name: 'Curved Path',
            type: 'path',
            x: 320,
            y: 340,
            width: 180,
            height: 110,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            skew: 0,
            opacity: 1,
            fill: '#7f9cff',
            stroke: '#e8f3ef',
            strokeWidth: 3,
            text: '',
            fontFamily: 'Arial',
            fontSize: 32,
            textColor: '#f4f6fb',
            textAlign: 'center',
            bold: false,
            buttonAction: null,
            closed: true,
            points: [
              { x: -60, y: -30, handleIn: { x: -10, y: 0 }, handleOut: { x: 10, y: 0 } },
              { x: 60, y: -30, handleIn: { x: -10, y: 0 }, handleOut: { x: 10, y: 15 } },
              { x: 0, y: 50, handleIn: { x: 15, y: 0 }, handleOut: { x: -15, y: 0 } },
            ],
            keyframes: [
              {
                frame: 1,
                x: 320,
                y: 340,
                width: 180,
                height: 110,
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
                skew: 0,
                opacity: 1,
                tween: 'linear',
              },
            ],
          },
        ],
      },
      {
        id: 'scene-12',
        name: 'Outro',
        loop: false,
        layers: [{ id: 'layer-4', name: 'End', visible: true, locked: false, order: 0 }],
        durationFrames: 60,
        startFrame: 10,
        elements: [],
      },
    ],
  };
}

test('serializeProject and parseProjectJson round-trip a full project losslessly', () => {
  const original = sampleProject();
  const json = serializeProject(original);
  const parsedEnvelope = JSON.parse(json);

  assert.equal(parsedEnvelope.format, PROJECT_FORMAT);
  assert.equal(parsedEnvelope.version, PROJECT_VERSION);

  const imported = parseProjectJson(json);
  assert.deepEqual(imported, original);
  assert.equal(nextIdSequenceForProject(imported), 12);
});

test('parseProjectJson accepts minimal hand-authored JSON and fills defaults', () => {
  const imported = parseProjectJson(JSON.stringify({
    stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
    scenes: [
      {
        name: 'Quick Scene',
        elements: [
          { type: 'circle', x: 200, y: 200, width: 80, height: 80 },
        ],
      },
    ],
  }));

  assert.equal(imported.scenes.length, 1);
  assert.equal(imported.scenes[0].durationFrames, 120);
  assert.equal(imported.scenes[0].loop, false);
  assert.equal(imported.scenes[0].elements[0].type, 'circle');
  assert.equal(imported.scenes[0].elements[0].keyframes.length, 1);
  assert.equal(imported.scenes[0].elements[0].keyframes[0].frame, 1);
});

test('parseProjectJson rejects invalid inputs with descriptive errors', () => {
  assert.throws(() => parseProjectJson('   '), /Paste animation JSON/);
  assert.throws(() => parseProjectJson('{bad json'), /Invalid JSON/);
  assert.throws(() => parseProjectJson('[]'), /must be an object/);
  assert.throws(
    () => parseProjectJson(JSON.stringify({ format: 'other', stage: {}, scenes: [{}] })),
    /Unsupported project format/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({ version: 99, stage: {}, scenes: [{}] })),
    /Unsupported project version/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 50, height: 450, frameRate: 24, background: '#101820' },
      scenes: [{ name: 'S1', durationFrames: 60, elements: [] }],
    })),
    /stage\.width/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: 'red' },
      scenes: [{ name: 'S1', durationFrames: 60, elements: [] }],
    })),
    /stage\.background/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
      scenes: [],
    })),
    /at least one scene/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
      scenes: [
        { id: 'dup', name: 'A', durationFrames: 60, elements: [] },
        { id: 'dup', name: 'B', durationFrames: 60, elements: [] },
      ],
    })),
    /Duplicate scene id/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
      scenes: [
        {
          id: 's1',
          name: 'A',
          durationFrames: 30,
          elements: [
            {
              id: 'e1',
              name: 'Path',
              type: 'path',
              closed: true,
              points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
            },
          ],
        },
      ],
    })),
    /at least 3 path points/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
      scenes: [
        {
          id: 's1',
          name: 'A',
          durationFrames: 30,
          elements: [
            {
              id: 'e1',
              name: 'Box',
              type: 'rectangle',
              keyframes: [
                { frame: 5, x: 10, y: 10 },
                { frame: 5, x: 20, y: 20 },
              ],
            },
          ],
        },
      ],
    })),
    /duplicate keyframe at frame 5/,
  );
  assert.throws(
    () => parseProjectJson(JSON.stringify({
      stage: { width: 800, height: 450, frameRate: 24, background: '#101820' },
      scenes: [
        {
          id: 's1',
          name: 'A',
          durationFrames: 30,
          elements: [
            {
              id: 'e1',
              name: 'Box',
              type: 'rectangle',
              keyframes: [{ frame: 31, x: 10, y: 10 }],
            },
          ],
        },
      ],
    })),
    /between 1 and 30/,
  );
});

test('legacy scenes acquire distinct layers alongside authored IDs', () => {
  const project = sampleProject();
  delete project.scenes[0].layers;
  for (const element of project.scenes[0].elements) delete element.layerId;
  project.scenes[1].layers[0].id = 'layer-imported-1';
  const parsed = parseProjectJson(serializeProject(project));
  assert.notEqual(parsed.scenes[0].layers[0].id, parsed.scenes[1].layers[0].id);
  assert.equal(parsed.scenes[0].elements[0].layerId, parsed.scenes[0].layers[0].id);
});

test('loop and inputText flags require booleans and inputs belong to text elements', () => {
  const project = sampleProject();
  const scene = project.scenes[0];
  scene.loop = 'false';
  assert.throws(() => parseProjectJson(JSON.stringify(project)), /loop must be a boolean/);
  scene.loop = false;
  scene.elements[1].inputText = 1;
  assert.throws(() => parseProjectJson(JSON.stringify(project)), /inputText must be a boolean/);
  scene.elements[1].inputText = true;
  scene.elements[0].inputText = true;
  assert.throws(() => parseProjectJson(JSON.stringify(project)), /requires a text field/);
});

test('validateButtonAction validates scene, frame, and element targets', () => {
  const project = sampleProject();
  const scene = project.scenes[0];

  assert.equal(validateButtonAction(null, scene, project).valid, true);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'play', target: null }, scene, project).valid, true);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'stop', target: null }, scene, project).valid, true);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'gotoScene', target: 'scene-12' }, scene, project).valid, true);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'gotoFrame', target: 45 }, scene, project).valid, true);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'toggleVisibility', target: 'element-5' }, scene, project).valid, true);

  assert.equal(validateButtonAction({ trigger: 'click', type: 'gotoScene', target: 'missing' }, scene, project).valid, false);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'gotoFrame', target: 91 }, scene, project).valid, false);
  assert.equal(validateButtonAction({ trigger: 'click', type: 'toggleVisibility', target: 'missing-el' }, scene, project).valid, false);
});

test('all six Studio samples round-trip and have valid interactive targets', () => {
  const examplesDir = path.join(__dirname, 'examples');
  const files = fs.readdirSync(examplesDir).filter(file => file.endsWith('.json')).sort();
  assert.equal(files.length, 6);

  for (const file of files) {
    const raw = fs.readFileSync(path.join(examplesDir, file), 'utf8');
    const parsed = parseProjectJson(raw);
    assert.deepEqual(parseProjectJson(serializeProject(parsed)), parsed);
    let buttonCount = 0;
    let tweenedCount = 0;
    for (const scene of parsed.scenes) {
      for (const element of scene.elements) {
        if (element.keyframes.length > 1) tweenedCount += 1;
        if (element.buttonAction) {
          buttonCount += 1;
          assert.ok(element.text, `${file}: ${element.name} should own its label`);
          const check = validateButtonAction(element.buttonAction, scene, parsed);
          assert.equal(check.valid, true, `${file} ${scene.id}/${element.id}: ${check.message}`);
        }
      }
    }
    assert.ok(buttonCount >= 3, `${file} should include interactive buttons`);
    if (file === '06-calculator.json') {
      assert.equal(buttonCount, 20);
      assert.equal(parsed.scenes[0].elements.filter(item => item.inputText).length, 1);
    } else {
      assert.ok(parsed.scenes.length >= 3);
      assert.ok(tweenedCount >= 3, `${file} should include multi-keyframe animations`);
    }
  }
});
