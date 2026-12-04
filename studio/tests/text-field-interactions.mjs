import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parse } from '../../swf2js/parser/swf-parser.js';
import { TAG } from '../../swf2js/decoder/tag-types.js';
import { writeSwf, encodeTag } from '../../swf2js/encoder/swf-writer.js';
import { convertSwf } from '../server/swf-import.js';

export async function verifyTextFields({ click, change, js, key, exportProject }) {
  const stage = { width: 800, height: 450, frameRate: 12 };
  const project = { stage, scenes: [{ id: 'one', durationFrames: 1, elements: [
    { id: 'entry', name: 'entry', type: 'text', x: 160, y: 60, text: 'Name',
      field: { html: true, htmlText: '<b>Name</b>', editable: true, selectable: true, wordWrap: true, multiline: true } },
    { id: 'echo', name: 'echo', type: 'text', x: 160, y: 130, text: '', field: { variable: 'user', selectable: true } },
    { id: 'rich', name: 'rich', type: 'text', x: 160, y: 185, text: 'Flash', field: { html: true, htmlText: '<i>Flash</i>', selectable: true } },
  ] }] };
  const load = async doc => {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(doc));
    await click('#project-io-submit');
  };
  const field = name => '[data-text-field="' + name + '"]';
  const set = (selector, value, type = 'change') => js(`{const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(type)}, {bubbles:true}));}`);
  const raze = new URL('../../archive/Swf/raze-2.swf', import.meta.url);
  if (existsSync(raze)) {
    const { doc } = await parse(await readFile(raze));
    const tags = doc.tags.filter(tag => [TAG.DefineFont3, TAG.DefineEditText].includes(tag.code) && [442, 443].includes(tag.data[0] | tag.data[1] << 8))
      .map(tag => encodeTag(tag.code, tag.data));
    tags.push(encodeTag(TAG.PlaceObject2, Uint8Array.of(2, 1, 0, 443 & 255, 443 >> 8)), encodeTag(TAG.ShowFrame));
    const movie = await convertSwf(writeSwf({ ...doc.header, frameCount: 1, tags }), { name: 'Embedded field' });
    await load(movie.project);
    assert.equal(await js("document.fonts.ready.then(() => [...document.fonts].filter(face => face.status === 'loaded' && face.family.includes('QTypeSquare-Book_12pt_st')).length)"), 1);
  }
  await load(project);
  assert.equal(await js("[...document.fonts].filter(face => face.family.includes('QTypeSquare-Book_12pt_st')).length"), 0, 'replacing a project releases its embedded faces');
  await click('[data-focus-key="object:entry"]');
  assert.equal(await js("document.querySelector('#input-text').checked"), true);
  const text = '[data-property="text"]';
  assert.equal(await js(`document.querySelector('${text}').value`), '<b>Name</b>');
  await set(text, '<b>PIN</b>', 'input');
  await set(field('variable'), 'user');
  await set(field('maxLength'), 3);
  for (const flag of ['password', 'multiline', 'wordWrap', 'border']) await click(field(flag));
  const saved = await exportProject();
  await load(saved);
  await click('#preview-button');
  const node = "document.querySelector('#preview-surface [data-element-id=entry]')";
  const echo = "document.querySelector('#preview-surface [data-element-id=echo]')";
  assert.deepEqual(await js(`[${node}.type, ${node}.value, ${node}.maxLength, ${node}.style.borderWidth, ${echo}.textContent]`),
    ['password', 'PIN', 3, '1px', 'PIN']);
  assert.equal(await js("document.querySelector('#preview-surface [data-element-id=rich] i').textContent"), 'Flash');
  await js(`${node}.focus(); ${node}.select()`);
  for (const n of ['1','2','3','4']) await key(n, 'Digit' + n, n.charCodeAt(0), 0, n);
  assert.deepEqual(await js(`[${node}.value, ${echo}.textContent]`), ['123', '123']);
  await click('#stop-button');
  assert.deepEqual(await exportProject(), saved);
  await click('[data-focus-key="object:entry"]');
  await click('#input-text');
  await click(field('password'));
  await click('#preview-button');
  assert.equal(await js(node + ".querySelector('b').textContent"), 'PIN', 'an edited HTML field displays its markup');
  await click('#stop-button');
}
