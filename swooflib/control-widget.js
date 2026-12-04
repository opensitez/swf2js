// Native input surfaces for authored Flash components. Hosts own placement, timeline scope,
// and variable binding. Reuse a widget for the lifetime of one display-list instance.
const choices = new Set(['ComboBox', 'List', 'DataGrid', 'TileList', 'Menu', 'MenuBar', 'Tree', 'Accordion']);
const number = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const textOf = item =>
  String(item && typeof item === 'object' ? item.label ?? item.name ?? Object.values(item)[0] ?? '' : item ?? '');
const selectedValue = (p, item, index) => p.data?.[index] ?? item?.data ?? item;
let nextWidgetId = 0;

export function controlValue(kind, p) {
  if (kind === 'RadioButton') return p.selectedData ?? (p.selected ? p.data ?? p.label : undefined);
  if (kind === 'CheckBox' || kind === 'Button') return !!p.selected;
  if (kind === 'TextInput' || kind === 'TextArea' || kind === 'Label') return p.text ?? '';
  if (kind === 'ColorPicker') return p.selectedColor;
  if (kind === 'DateChooser' || kind === 'DateField') return p.selectedDate;
  if (kind === 'ScrollBar' || kind === 'ScrollPane') return p.scrollPosition ?? 0;
  if (kind === 'ProgressBar') return p.percentComplete ?? 0;
  if (kind === 'Loader') return p.percentLoaded ?? 0;
  if (choices.has(kind)) return p.value ?? selectedValue(p, indexedItems(p, kind)[p.selectedIndex], p.selectedIndex);
  return p.value;
}

export function controlValueChange(kind, p, value) {
  if (kind === 'RadioButton') return { selected: (p.data ?? p.label) === value };
  if (kind === 'Button' || kind === 'CheckBox') return { selected: !!value };
  if (kind === 'TextInput' || kind === 'TextArea' || kind === 'Label') return { text: String(value ?? '') };
  if (kind === 'ColorPicker') return { selectedColor: value };
  if (kind === 'DateChooser' || kind === 'DateField') return { selectedDate: value };
  if (kind === 'ScrollBar') return { scrollPosition: number(value, 0) };
  if (kind === 'ScrollPane') return { scrollPosition: number(value, 0), verticalScrollPosition: number(value, 0) };
  if (kind === 'ProgressBar') return { percentComplete: number(value, 0) };
  if (kind === 'Loader') return { percentLoaded: number(value, 0) };
  if (choices.has(kind)) {
    const items = indexedItems(p, kind);
    return { selectedIndex: items.findIndex((item, i) => selectedValue(p, item, i) === value), value };
  }
  return { value };
}

function element(tag, parent, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  parent.append(el);
  return el;
}

export function formattedText(source) {
  // Copy Flash's inline text styles into a fresh fragment. The parsed source stays inert.
  const template = document.createElement('template');
  template.innerHTML = String(source ?? '');
  const fragment = document.createDocumentFragment();
  function append(from, to) {
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) to.append(document.createTextNode(child.data));
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.localName;
      if (['script','style','template'].includes(tag)) continue;
      if (tag === 'br' || tag === 'sbr') {
        to.append(document.createElement('br'));
        // HTML's parser treats Flash's self-closing SBR as a container.
        if (tag === 'sbr') append(child, to);
        continue;
      }
      const target = ['b','i','u','strong','em','p','font'].includes(tag)
        ? element(tag === 'font' ? 'span' : tag, to) : to;
      if (tag === 'font') {
        target.style.color = child.getAttribute('color') ?? '';
        target.style.fontFamily = child.getAttribute('face') ?? '';
        const size = Number(child.getAttribute('size'));
        if (size > 0) target.style.fontSize = size + 'px';
        const spacing = child.getAttribute('letterspacing');
        if (spacing?.trim() && Number.isFinite(+spacing)) target.style.letterSpacing = Number(spacing) + 'px';
        const kern = child.getAttribute('kerning');
        if (kern === '0' || kern === '1') target.style.fontKerning = kern === '1' ? 'normal' : 'none';
      } else if (tag === 'p') {
        const align = child.getAttribute('align');
        if (['left', 'right', 'center', 'justify'].includes(align)) target.style.textAlign = align;
      }
      append(child, target);
    }
  }
  append(template.content, fragment);
  return fragment;
}

// Flash TextField.restrict switches between included and excluded ranges at unescaped ^.
function restrictText(text, restrict) {
  if (!restrict || typeof restrict !== 'string') return text;
  const tokens = [];
  for (let i = 0; i < restrict.length; i++) {
    const escaped = restrict[i] === '\\' && i + 1 < restrict.length;
    tokens.push({ char: escaped ? restrict[++i] : restrict[i], escaped });
  }
  return Array.from(text)
    .filter(char => {
      let allow = tokens[0]?.char === '^' && !tokens[0].escaped;
      let include = true;
      for (let i = 0; i < tokens.length; i++) {
        const from = tokens[i];
        if (from.char === '^' && !from.escaped) {
          include = !include;
          continue;
        }
        let to = from;
        if (tokens[i + 1]?.char === '-' && !tokens[i + 1].escaped && tokens[i + 2]) {
          to = tokens[i + 2];
          i += 2;
        }
        if (char >= from.char && char <= to.char) allow = include;
      }
      return allow;
    })
    .join('');
}

export function choiceItems(p) {
  const source = p.dataProvider?.length ? p.dataProvider : p.labels ?? [];
  if (Array.isArray(source)) return source;
  if (typeof source !== 'string' || !source.trim().startsWith('<') || typeof DOMParser === 'undefined') return [];
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
  const read = el => ({
    label: el.getAttribute('label') ?? el.localName,
    data: el.getAttribute('data'),
    children: [...el.children].map(read)
  });
  return [...root.children].map(read);
}

function childrenOf(item) {
  const children = item?.children ?? item?.items;
  return Array.isArray(children) ? children : [];
}

function indexedItems(p, kind) {
  const items = choiceItems(p);
  if (!['Tree', 'Accordion', 'Menu', 'MenuBar', 'TileList'].includes(kind)) return items;
  const flatten = list => list.flatMap(item => [item, ...flatten(childrenOf(item))]);
  return flatten(items);
}

function dateString(date) {
  if (!date) return '';
  if (typeof date === 'string' && /^\d{4}-\d\d-\d\d/.test(date)) return date.slice(0, 10);
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? '' : dayString(d);
}
const dayString =
  d => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');

export function createControlWidget(
  kind, parameters = {}, { name = kind, groupScope = '', onEvent = () => { }, resolveContent } = {}) {
  const node = document.createElement('div');
  const uid = 'swoof-control-' + (++nextWidgetId);
  node.dataset.control = kind;
  Object.assign(node.style, {
    position: 'relative',
    width: '100%',
    height: '100%',
    boxSizing: 'border-box',
    font: '13px Arial, sans-serif',
    lineHeight: 'normal',
    colorScheme: 'light',
    color: '#202328',
    pointerEvents: 'auto'
  });
  let p = { ...parameters };
  if (kind === 'Loader') p.percentLoaded ??= 0;
  if (kind === 'ScrollPane') {
    p.verticalScrollPosition ??= p.scrollPosition ?? 0;
    p.scrollPosition = p.verticalScrollPosition;
    p.horizontalScrollPosition ??= 0;
  }
  let input, viewMonth;

  function changed(type, fields = {}) {
    if (p.enabled === false || p.visible === false) return;
    Object.assign(p, fields);
    onEvent(type, getProperties());
  }
  function getProperties() {
    if (choices.has(kind)) {
      const items = indexedItems(p, kind);
      if (input?.tagName === 'SELECT') p.selectedIndex = input.selectedIndex;
      p.selectedItem = items[p.selectedIndex];
      if (p.selectedItem !== undefined)
        p.value = p.data?.[p.selectedIndex] ?? p.selectedItem?.data ?? p.selectedItem;
      else if (!p.editable)
        p.value = undefined;
      if (input?.multiple) p.selectedIndices = Array.from(input.selectedOptions, opt => opt.index);
    }
    if (kind === 'RadioButton' && input) {
      p.selected = input.checked;
      const group = input.ownerDocument.getElementsByName(input.name);
      const active = Array.from(group).find(other => other.checked);
      return { ...p, selectedData: active?.__swoofRadioData };
    }
    return { ...p };
  }
  function field(tag, parent = node, label = name) {
    const child = element(tag, parent);
    child.setAttribute('aria-label', label);
    Object.assign(child.style, {
      position: 'static',
      boxSizing: 'border-box',
      font: 'inherit',
      color: 'inherit',
      width: '100%',
      height: '100%',
      margin: '0',
      minWidth: '0',
      minHeight: '0'
    });
    if (child.tagName === 'BUTTON') child.type = 'button';
    if ('disabled' in child) child.disabled = p.enabled === false;
    return child;
  }
  function select(i, items, event = 'change', indices = [i]) {
    const value = p.data?.[i] ?? items[i]?.data ?? items[i];
    changed(event, { selectedIndex: i, selectedIndices: indices, selectedItem: items[i], value });
  }
  function media(src, parent) {
    const url = resolveContent?.(src);
    if (!url) return null;
    const img = element('img', parent);
    img.alt = name;
    if (p.scaleContent !== false)
      Object.assign(img.style, { objectFit: 'contain', width: '100%', height: '100%' });
    return { img, url };
  }
  function mountChecks() {
    const label = element('label', node);
    Object.assign(label.style, {
      display: 'flex',
      gap: '4px',
      width: '100%',
      height: '100%',
      alignItems: 'center',
      flexDirection: ({ left: 'row-reverse', top: 'column-reverse', bottom: 'column' })[p.labelPlacement] ?? 'row'
    });
    input = field('input', label, p.label ?? name);
    input.type = kind === 'RadioButton' ? 'radio' : 'checkbox';
    input.style.width = input.style.height = 'auto';
    if (input.type === 'radio') {
      input.name = JSON.stringify([groupScope, p.groupName ?? 'radioGroup']);
      input.__swoofRadioData = p.data ?? p.label;
    }
    input.checked = !!p.selected;
    label.append(document.createTextNode(p.label ?? name));
    input.onclick = () => changed('click', { selected: input.checked });
  }
  function mountText() {
    if (kind === 'TextArea' && p.html) {
      input = field('div');
      input.setAttribute('role','textbox');
      input.setAttribute('aria-multiline','true');
      input.contentEditable = p.editable === false ? 'false' : 'plaintext-only';
      input.tabIndex = p.enabled === false ? -1 : 0;
      Object.assign(input.style,{background:'#fff',overflow:'auto',border:'1px solid #888',padding:'2px',
        whiteSpace:p.wordWrap === false ? 'pre' : 'pre-wrap'});
      input.append(formattedText(p.text));
      input.oninput = () => changed('change',{text:input.innerHTML});
      return;
    }
    input = field(kind === 'TextArea' ? 'textarea' : 'input');
    if (kind === 'TextInput')
      input.type = p.password ? 'password' : 'text';
    else {
      input.wrap = p.wordWrap === false ? 'off' : 'soft';
      input.style.resize = 'none';
    }
    input.value = p.text ?? '';
    input.readOnly = p.editable === false;
    if (number(p.maxChars, 0) > 0) input.maxLength = p.maxChars;
    const update = () => {
      const value = restrictText(input.value, p.restrict);
      if (input.value !== value) input.value = value;
      if (p.text !== value) changed('change', { text: value });
    };
    input.oninput = e => {
      if (!e.isComposing) update();
    };
    input.oncompositionend = update;
    if (kind === 'TextInput')
      input.onkeydown = e => {
        if (e.key === 'Enter' && !e.isComposing) changed('enter', { text: input.value });
      };
  }
  // The top layer keeps dropdowns usable inside a scaled or clipped movie.
  function popup(anchor, body, role, width) {
    body.popover = 'auto';
    body.id = uid + '-popup';
    body.setAttribute('role', role);
    body.setAttribute('aria-label', name);
    Object.assign(body.style, { position: 'fixed', inset: 'auto', margin: '0', padding: '2px',
      border: '1px solid #888', boxSizing: 'border-box', overflow: 'auto', maxHeight: '95vh' });
    anchor.setAttribute('aria-haspopup', role);
    anchor.setAttribute('aria-controls', body.id);
    anchor.setAttribute('aria-expanded', 'false');
    body.addEventListener('toggle', () => anchor.setAttribute('aria-expanded', String(body.matches(':popover-open'))));
    const open = () => {
      if (p.enabled === false || !node.isConnected) return;
      const rect = node.getBoundingClientRect();
      body.style.width = Math.min(innerWidth, width ?? rect.width) + 'px';
      body.showPopover();
      body.style.left = Math.max(0, Math.min(innerWidth - body.offsetWidth, rect.left)) + 'px';
      body.style.top = (rect.bottom + body.offsetHeight <= innerHeight ? rect.bottom :
        Math.max(0, rect.top - body.offsetHeight)) + 'px';
    };
    const close = () => { body.hidePopover(); anchor.focus(); };
    anchor.onclick = () => body.matches(':popover-open') ? close() : open();
    return { open, close };
  }
  function mountCombo(items) {
    const editable = p.editable;
    input = field(editable ? 'input' : 'button');
    input.setAttribute('role', 'combobox');
    const list = element('select', node);
    list.setAttribute('aria-label', name + ' choices');
    list.size = Math.max(2, Math.min(Number(p.rowCount) || 5, items.length));
    if (p.rowCount === 1 || items.length === 1) list.style.height = '1.7em';
    for (const item of items) element('option', list, textOf(item));
    list.selectedIndex = p.selectedIndex;
    const caption = textOf(items[p.selectedIndex]);
    if (editable) input.value = p.text ?? caption;
    else input.textContent = caption + ' ▾';
    const menu = popup(input, list, 'listbox');
    function choose() {
      const i = list.selectedIndex;
      if (i < 0) return;
      const text = textOf(items[i]);
      if (editable) input.value = text;
      else input.textContent = text + ' ▾';
      menu.close();
      changed('change', { text, selectedIndex: i, selectedItem: items[i], value: selectedValue(p, items[i], i) });
    }
    list.onclick = choose;
    list.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu.close(); }
    };
    input.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); menu.open(); list.focus();
      }
    };
    if (editable) input.oninput = () => {
      const i = items.findIndex(item => textOf(item) === input.value);
      list.selectedIndex = i;
      changed('change', { text: input.value, selectedIndex: i, value: i < 0 ? input.value : selectedValue(p, items[i], i) });
    };
  }
  function mountChoices() {
    const items = choiceItems(p);
    if (kind === 'ComboBox') { mountCombo(items); return; }
    input = field('select');
    if (kind === 'List') {
      input.multiple = !!p.multipleSelection;
      input.size = Math.max(2, p.rowCount || items.length || 2);
    }
    for (const [i, item] of items.entries()) {
      const option = element('option', input, textOf(item));
      option.value = String(i);
      if (p.rowHeight && kind === 'List') option.style.minHeight = number(p.rowHeight, 16) + 'px';
    }
    if (input.multiple && p.selectedIndices?.length)
      for (const option of input.options) option.selected = p.selectedIndices.includes(option.index);
    else
      input.selectedIndex = p.selectedIndex ?? (kind === 'List' ? -1 : 0);
    input.onchange = () =>
      select(input.selectedIndex, items, 'change', Array.from(input.selectedOptions, opt => opt.index));
  }
  function mountRange() {
    input = field('input');
    input.type = kind === 'NumericStepper' ? 'number' : 'range';
    const scroll = kind === 'ScrollBar';
    const min = number(scroll ? p.minScrollPosition ?? p.minimum : p.minimum, 0);
    const max = Math.max(min, number(scroll ? p.maxScrollPosition ?? p.maximum : p.maximum, 100));
    const step = number(p.stepSize ?? p.snapInterval ?? p.lineScrollSize, 1);
    input.min = min;
    input.max = max;
    input.step = step > 0 ? step : 'any';
    const normalize = raw => {
      const bounded = Math.max(min, Math.min(max, number(raw, min)));
      if (step <= 0) return bounded;
      return Math.max(min, Math.min(max, Number((min + step * Math.round((bounded - min) / step)).toFixed(10))));
    };
    const property = scroll ? 'scrollPosition' : 'value';
    input.value = p[property] = normalize(p[property]);
    if (input.type === 'range' && (scroll ? !p.horizontal : p.direction === 'vertical')) {
      input.style.writingMode = 'vertical-lr';
      input.style.direction = scroll ? 'ltr' : 'rtl';
    }
    const update = () => {
      let value = input.valueAsNumber;
      if (!Number.isFinite(value)) return;
      value = normalize(value);
      if (input.valueAsNumber !== value) input.valueAsNumber = value;
      if (p[property] !== value) changed(scroll ? 'scroll' : 'change', { [property]: value });
    };
    input.oninput = input.onchange = update;
  }
  function listKeyboard(parent, selector) {
    parent.addEventListener('keydown', e => {
      const items = [...parent.querySelectorAll(selector)].filter(x => !x.disabled && x.getClientRects().length);
      let i = items.indexOf(e.target);
      if (i < 0) return;
      if (e.key === 'Home')
        i = 0;
      else if (e.key === 'End')
        i = items.length - 1;
      else if (['ArrowDown', 'ArrowRight'].includes(e.key))
        i = Math.min(i + 1, items.length - 1);
      else if (['ArrowUp', 'ArrowLeft'].includes(e.key))
        i = Math.max(i - 1, 0);
      else
        return;
      e.preventDefault();
      items[i]?.focus();
    });
  }
  function mountCollection() {
    const items = choiceItems(p);
    const body = element('div', node);
    Object.assign(body.style, {
      height: '100%',
      overflow: 'auto',
      background: '#fff',
      border: '1px solid #888',
      boxSizing: 'border-box'
    });
    if (kind === 'DataGrid') {
      const table = element('table', body);
      table.style.width = '100%';
      table.style.borderCollapse = 'collapse';
      const columns = p.columns?.length ?
        p.columns :
        (typeof items[0] === 'object' && items[0] ? Object.keys(items[0]) : ['label']);
      const header = element('tr', element('thead', table));
      for (const col of columns) element('th', header, col?.headerText ?? col?.label ?? col?.dataField ?? String(col ?? ''));
      const rows = element('tbody', table);
      for (const [i, item] of items.entries()) {
        const row = element('tr', rows);
        row.tabIndex = 0;
        for (const col of columns)
          element('td', row, item?.[col?.dataField ?? col] ?? (columns.length === 1 ? textOf(item) : ''));
        const pick = () => {
          select(i, items);
          for (const tr of rows.children) tr.style.background = tr === row ? '#b8d7fc' : '';
        };
        row.onclick = pick;
        row.onkeydown = e => {
          if (['Enter', ' '].includes(e.key)) {
            e.preventDefault();
            pick();
          }
        };
        if (p.selectedIndex === i) row.style.background = '#b8d7fc';
      }
      listKeyboard(body, 'tbody tr');
    } else {
      if (kind === 'MenuBar' || kind === 'TileList')
        Object.assign(body.style, { display: 'flex', alignContent: 'start', flexWrap: 'wrap' });
      let index = 0;
      const append = (item, parent) => {
        const i = index++;
        const label = textOf(item);
        const children = childrenOf(item);
        const expandable = children.length || kind === 'Accordion';
        let holder = parent;
        let itemNode;
        if (expandable) {
          const details = element('details', parent);
          if (kind === 'Accordion') details.name = uid;
          itemNode = element('summary', details, label);
          holder = details;
        } else {
          itemNode = field('button', parent, label);
          itemNode.textContent = label;
        }
        Object.assign(itemNode.style, {
          width: ['TileList', 'MenuBar'].includes(kind) ? 'auto' : '100%',
          height: 'auto',
          textAlign: 'left'
        });
        if (i === p.selectedIndex) itemNode.style.background = '#b8d7fc';
        itemNode.onclick = () => {
          for (const old of body.querySelectorAll('[aria-current="true"]')) {
            old.removeAttribute('aria-current');
            old.style.background = '';
          }
          itemNode.setAttribute('aria-current', 'true');
          itemNode.style.background = '#b8d7fc';
          changed('change', { selectedIndex: i, selectedItem: item, value: p.data?.[i] ?? item?.data ?? item });
        };
        if (i === p.selectedIndex) itemNode.setAttribute('aria-current', 'true');
        if (expandable) {
          if (item?.content) element('div', holder, String(item.content));
          for (const child of children) append(child, holder);
        }
      };
      for (const item of items) append(item, body);
      listKeyboard(body, 'button,summary');
    }
  }
  function mountDateChooser(parent = node, onSelect) {
    const date = dateString(p.selectedDate);
    viewMonth ??= date ? new Date(date + 'T12:00:00') : new Date();
    const month = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1, 12);
    const wrap = element('div', parent);
    Object.assign(wrap.style, {
      display: 'grid',
      gridTemplateColumns: 'repeat(7, 1fr)',
      gridTemplateRows: 'repeat(8, 1fr)',
      height: '100%',
      background: 'white'
    });
    for (const [label, delta] of [['Previous month', -1], ['Next month', 1]]) {
      const btn = field('button', wrap, label);
      btn.textContent = delta < 0 ? '‹' : '›';
      btn.style.gridColumn = delta < 0 ? '1' : '7';
      btn.style.gridRow = '1';
      btn.onclick = () => {
        viewMonth = new Date(month.getFullYear(), month.getMonth() + delta, 1, 12);
        wrap.remove();
        mountDateChooser(parent, onSelect);
        parent.querySelector('[aria-label="' + label + '"]')?.focus();
      };
    }
    const caption = element('span', wrap, month.toLocaleString(undefined, { month: 'short', year: 'numeric' }));
    Object.assign(caption.style, { gridColumn: '2 / 7', gridRow: '1', textAlign: 'center', alignSelf: 'center' });
    const first = ((Number(p.firstDayOfWeek) || 0) % 7 + 7) % 7;
    for (let i = 0; i < 7; i++) {
      const day = (first + i) % 7;
      const d = element('span', wrap, p.dayNames?.[day] ?? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][day]);
      Object.assign(d.style, { gridColumn: String(i + 1), gridRow: '2', textAlign: 'center' });
    }
    const offset = (month.getDay() - first + 7) % 7;
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    for (let day = 1; day <= days; day++) {
      const d = new Date(month.getFullYear(), month.getMonth(), day, 12), key = dayString(d),
        cell = offset + day - 1;
      const btn = field('button', wrap, key);
      btn.textContent = String(day);
      Object.assign(
        btn.style, { gridColumn: String(cell % 7 + 1), gridRow: String(3 + Math.floor(cell / 7)), padding: '0' });
      btn.setAttribute('aria-pressed', String(key === date));
      if (key === date) btn.style.background = '#b8d7fc';
      btn.onclick = () => {
        if (onSelect) onSelect(key);
        changed('change', { selectedDate: key });
        for (const b of wrap.querySelectorAll('[aria-pressed]')) {
          b.setAttribute('aria-pressed', String(b === btn));
          b.style.background = b === btn ? '#b8d7fc' : '';
        }
      };
    }
    listKeyboard(wrap, 'button');
  }
  function mountPanel() {
    const panel = element('div', node);
    function closePanel() {
      node.hidden = true;
      changed('close', { visible: false });
    }
    Object.assign(panel.style, {
      height: '100%',
      boxSizing: 'border-box',
      background: '#fff',
      border: '1px solid #898989',
      display: 'flex',
      flexDirection: 'column'
    });
    if (kind === 'Window' || kind === 'Alert') {
      const head = element('div', panel), title = element('strong', head, p.title ?? name);
      Object.assign(
        head.style, { display: 'flex', justifyContent: 'space-between', background: '#dbe1e6', padding: '3px' });
      title.style.alignSelf = 'center';
      if (p.closeButton !== false) {
        const close = field('button', head, 'Close');
        close.textContent = '×';
        close.style.width = 'auto';
        close.onclick = e => {
          e.stopPropagation();
          closePanel();
        };
      }
      panel.onclick = () => changed('click');
    }
    const body = element('div', panel);
    body.dataset.scrollContent = '';
    Object.assign(body.style, { minHeight: '0', flex: '1', overflow: 'auto' });
    const restoreScroll = () => {
      body.scrollLeft = p.horizontalScrollPosition ?? 0;
      body.scrollTop = p.verticalScrollPosition ?? p.scrollPosition ?? 0;
    };
    if (kind === 'ScrollPane') {
      const overflow = policy => ({ on: 'scroll', off: 'hidden' })[policy] ?? 'auto';
      body.style.overflowX = overflow(p.hScrollPolicy);
      body.style.overflowY = overflow(p.vScrollPolicy);
      body.tabIndex = 0;
      queueMicrotask(restoreScroll);
      body.onscroll = () => {
        if (!node.contains(body) ||
            (p.verticalScrollPosition === body.scrollTop && p.horizontalScrollPosition === body.scrollLeft)) return;
        changed('scroll', { scrollPosition: body.scrollTop, verticalScrollPosition: body.scrollTop,
          horizontalScrollPosition: body.scrollLeft });
      };
    }
    if (kind === 'Loader' && p.autoLoad === false) return;
    if (p.contentPath) {
      const file = media(p.contentPath, body);
      if (file) {
        if (kind === 'ScrollPane') {
          Object.assign(file.img.style, { width: 'auto', height: 'auto', maxWidth: 'none' });
          file.img.onload = restoreScroll;
        }
        if (kind === 'Loader') file.img.onload = () => {
          if (node.contains(file.img)) changed('complete', { percentLoaded: 100 });
        };
        file.img.src = file.url;
      } else
        element('span', body, String(p.contentPath));
    }
    if (p.text) element('p', body, p.text);
    if (kind === 'Alert') {
      const ok = field('button', panel, p.okLabel ?? 'OK');
      ok.textContent = p.okLabel ?? 'OK';
      ok.style.height = 'auto';
      ok.onclick = e => {
        e.stopPropagation();
        changed('click');
        closePanel();
      };
    }
  }
  function render() {
    node.replaceChildren();
    input = null;
    node.hidden = p.visible === false;
    node.inert = p.enabled === false;
    if (kind === 'CheckBox' || kind === 'RadioButton')
      mountChecks();
    else if (kind === 'Button') {
      input = field('button');
      const icon = p.icon && media(p.icon, input);
      if (icon) {
        Object.assign(input.style, { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '3px',
          flexDirection: ({ left: 'row-reverse', top: 'column-reverse', bottom: 'column' })[p.labelPlacement] ?? 'row' });
        Object.assign(icon.img.style, { width: 'auto', height: 'auto', maxHeight: '100%', maxWidth: '100%', minHeight: '0', minWidth: '0' });
        icon.img.src = icon.url;
      }
      input.append(document.createTextNode(p.label ?? name));
      if (p.toggle) input.setAttribute('aria-pressed', String(!!p.selected));
      input.onclick = () => {
        const selected = p.toggle ? !p.selected : !!p.selected;
        if (p.toggle) input.setAttribute('aria-pressed', String(selected));
        changed('click', { selected });
      };
    } else if (kind === 'TextInput' || kind === 'TextArea')
      mountText();
    else if (kind === 'ComboBox' || kind === 'List')
      mountChoices();
    else if (['ScrollBar', 'Slider', 'NumericStepper'].includes(kind))
      mountRange();
    else if (kind === 'ProgressBar') {
      const label = element('label', node);
      Object.assign(label.style, { display: 'flex', alignItems: 'center', width: '100%', height: '100%' });
      input = field('progress', label);
      input.max = 100;
      if (p.mode !== 'indeterminate') input.value = number(p.percentComplete, 0);
      if (p.direction === 'left') input.style.direction = 'rtl';
      if (p.label)
        label.append(
          document.createTextNode(String(p.label).replace('%3', String(input.value)).replace('%%', '%')));
    } else if (kind === 'Label') {
      const label = element('span', node);
      label.append(p.html ? formattedText(p.text) : p.text ?? name);
      label.style.whiteSpace = p.autoSize ? 'pre' : 'pre-wrap';
    } else if (kind === 'ColorPicker') {
      input = field('input');
      input.type = 'color';
      input.value = typeof p.selectedColor === 'number' ? '#' + p.selectedColor.toString(16).padStart(6, '0') :
        p.selectedColor ?? '#000000';
      input.oninput = input.onchange = () => {
        const color = typeof p.selectedColor === 'number' ? parseInt(input.value.slice(1), 16) : input.value;
        if (color !== p.selectedColor) changed('change', { selectedColor: color });
      };
    } else if (kind === 'DateField') {
      const row = element('div', node);
      Object.assign(row.style, { display: 'flex', height: '100%' });
      input = field('input', row);
      input.placeholder = 'YYYY-MM-DD';
      input.value = dateString(p.selectedDate);
      input.onchange = () => {
        const value = input.value.trim();
        const parsed = new Date(value + 'T12:00:00');
        if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || dayString(parsed) !== value)) {
          input.value = dateString(p.selectedDate);
          return;
        }
        viewMonth = null;
        changed('change', { selectedDate: value });
        calendar.replaceChildren();
        drawCalendar();
      };
      const trigger = field('button', row, 'Choose date');
      trigger.textContent = '▾';
      trigger.style.width = '2em';
      const calendar = element('div', node);
      calendar.style.height = '190px';
      const menu = popup(trigger, calendar, 'dialog', 240);
      const drawCalendar = () => mountDateChooser(calendar, key => { input.value = key; menu.close(); });
      drawCalendar();
      calendar.onkeydown = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu.close(); }
      };
    } else if (kind === 'DateChooser')
      mountDateChooser();
    else if (choices.has(kind))
      mountCollection();
    else
      mountPanel();
  }
  function setParameters(parameters) {
    const old = p;
    if (JSON.stringify(old) === JSON.stringify(parameters)) return;
    const focused = node.contains(document.activeElement),
      selection = focused && input && typeof input.selectionStart === 'number' ?
        [input.selectionStart, input.selectionEnd] :
        null;
    p = { ...parameters };
    if (kind === 'List' && p.multipleSelection && p.selectedIndex !== old.selectedIndex &&
        p.selectedIndices === old.selectedIndices) p.selectedIndices = p.selectedIndex < 0 ? [] : [p.selectedIndex];
    if (kind === 'ScrollPane') {
      if (p.scrollPosition !== old.scrollPosition) p.verticalScrollPosition = p.scrollPosition;
      else p.scrollPosition = p.verticalScrollPosition;
    }
    if (choices.has(kind) && p.selectedIndex === old.selectedIndex && p.value !== old.value) {
      Object.assign(p, controlValueChange(kind, p, p.value));
      if (p.editable) p.text = textOf(choiceItems(p)[p.selectedIndex] ?? p.value);
    } else if (p.editable && choices.has(kind) && p.selectedIndex !== old.selectedIndex) {
      p.text = textOf(choiceItems(p)[p.selectedIndex]);
    }
    if (p.selectedDate !== old.selectedDate) viewMonth = null;
    render();
    if (focused && input) {
      input.focus({ preventScroll: true });
      if (selection && input.setSelectionRange) input.setSelectionRange(...selection);
    }
    if (kind === 'ProgressBar' && old.percentComplete !== p.percentComplete) {
      changed('progress');
      if (number(p.percentComplete, 0) >= 100) changed('complete');
    }
  }
  render();
  return {
    node,
    getProperties,
    setParameters,
    getValue: () => controlValue(kind, getProperties()),
    setValue: value => setParameters({ ...getProperties(), ...controlValueChange(kind, p, value) })
  };
}
