import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';

it('leaves the authored nested slope-search loops when both probes find the floor', async () => {
  const { doc } = await parse(readFileSync('archive/flasharchive/Super Mario 63.swf'));
  const action = decode(doc).tags.find(tag => tag.type === 'DoAction' &&
    Buffer.from(tag.bytecode).includes('CharRotationCode\0Course\0Char\0rotation\0'));
  const script = transpileAvm1(action.bytecode);
  const root = new Function(`${AVM1_RUNTIME_STUB}\n(function () { ${script} }).call(root);\nreturn root;`)();
  root.Course = root.createEmptyMovieClip('Course', 1);
  root.Course.Char = root.Course.createEmptyMovieClip('Char', 1);
  root.Course.Char.y = 100;
  root.coursescale = 100;
  root.angleToRadians = degrees => degrees * Math.PI / 180;
  root.radiansToAngle = radians => radians * 180 / Math.PI;
  let probes = 0;
  root.Course.Platforms = {
    hitTest(_x, y) {
      if (++probes > 500) throw new Error('Slope-search loop did not advance');
      return y > 100;
    },
  };
  root.Course.BPlatforms = { hitTest: () => false };

  expect(() => root.CharRotationCode()).not.toThrow();
  expect(probes).toBeGreaterThan(10);
  expect(root.Course.Char.rotation).toBe(0);
});
