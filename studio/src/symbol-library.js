import { referencesSymbol } from './symbols.js';

export function createSymbolLibrary({ create, edit, place, back }) {
  const list = document.querySelector('#symbol-library');
  const newButton = document.querySelector('#new-symbol');
  const placeButton = document.querySelector('#place-symbol');
  const editButton = document.querySelector('#edit-symbol');
  const backButton = document.querySelector('#leave-symbol');
  let state;
  newButton.addEventListener('click', create);
  editButton.addEventListener('click', () => edit(list.value));
  placeButton.addEventListener('click', () => place(list.value));
  backButton.addEventListener('click', back);
  list.addEventListener('change', updateButtons);

  function updateButtons() {
    const { definitions, timeline, locked, layerLocked, editing } = state;
    const selected = definitions.get(list.value);
    list.disabled = locked || !definitions.size;
    newButton.disabled = locked;
    editButton.disabled = locked || !selected || selected === timeline;
    placeButton.disabled = locked || layerLocked || !selected ||
      (editing && referencesSymbol(definitions, selected, timeline.id));
    backButton.hidden = !editing;
    backButton.disabled = locked;
  }
  return function render(symbols, timeline, editing, locked, layerLocked, preferred) {
    const selected = preferred || list.value;
    const definitions = new Map(symbols.map(item => [item.id, item]));
    list.replaceChildren(...symbols.map(item => new Option(item.name, item.id)));
    if (!symbols.length) list.add(new Option('No symbols yet', ''));
    if (definitions.has(selected)) list.value = selected;
    state = { definitions, timeline, locked, layerLocked, editing };
    updateButtons();
  };
}
