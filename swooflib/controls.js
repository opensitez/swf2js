// Canvas artwork and value API for author-created components. Imported Flash components
// keep their own skins and implementation.
import { controlDefinitions } from './control-definitions.js';
import { choiceItems, controlValue, controlValueChange, createControlWidget } from './control-widget.js';
import { Event } from './events.js';
import { Sprite } from './graphics.js';
import { Matrix } from './geom.js';
import { TextField } from './text-field.js';
import { TextFormat } from './text.js';

const optionLabel = item =>
  String(item && typeof item === 'object' ? item.label ?? item.name ?? Object.values(item)[0] ?? '' : item ?? '');
const ink = 0x20252a, border = 0x90979d, face = 0xe8ecef, paper = 0xffffff, accent = 0x447fc0;

export class Control extends Sprite {
  constructor(
    kind, parameters = {}, width = controlDefinitions[kind].width, height = controlDefinitions[kind].height,
    resolveBitmap) {
    super();
    this.kind = kind;
    this.parameters = { ...controlDefinitions[kind].parameters, ...parameters };
    this.controlWidth = width;
    this.controlHeight = height;
    this.resolveBitmap = resolveBitmap;
    this.redraw();
  }

  getValue() {
    if (this.widget) return this.widget.getValue();
    return controlValue(this.kind, this.parameters);
  }

  setValue(value) {
    this.setParameters(controlValueChange(this.kind, this.parameters, value));
  }

  setParameters(fields) {
    Object.assign(this.parameters, fields);
    if (fields.selectedIndex !== undefined && fields.value === undefined) delete this.parameters.value;
    if (this.widget) {
      this.widget.setParameters(this.parameters);
      Object.assign(this.parameters, this.widget.getProperties());
    }
    this.redraw();
  }

  // Mount this instance's interactive surface. Property edits and native input now update
  // the same component, including v2-style listeners registered on the display object.
  createWidget(options = {}) {
    if (!this.widget) {
      this.widget = createControlWidget(this.kind, this.parameters, {
        ...options,
        onEvent: (type, fields) => {
          Object.assign(this.parameters, fields);
          this.redraw();
          this.dispatchEvent(new Event(type));
          options.onEvent?.(type, fields);
        }
      });
    }
    return this.widget;
  }

  redraw() {
    const p = this.parameters, kind = this.kind, w = this.controlWidth, h = this.controlHeight;
    const g = this.graphics;
    g.clear();
    this.removeChildren();
    this.visible = p.visible !== false;
    const rect = (x, y, width, height, color, outline = false) => {
      if (width <= 0 || height <= 0) return;
      if (outline)
        g.lineStyle(1, border);
      else
        g.lineStyle();
      g.beginFill(color);
      g.drawRect(x - w / 2, y - h / 2, width, height);
      g.endFill();
    };
    const line = (x, y, x2, y2, color = border, size = 1) => {
      g.lineStyle(size, color);
      g.moveTo(x - w / 2, y - h / 2);
      g.lineTo(x2 - w / 2, y2 - h / 2);
    };
    const label = (value, x = 3, y = 0, width = w - x, height = h - y, align = 'left', bold = false) => {
      if (!width || height < 5) return;
      const text = new TextField();
      text.defaultTextFormat = new TextFormat(
        'Arial', Math.min(13, height), p.enabled === false ? border : ink, bold, false, false, null, null, align);
      if (p.html && (kind === 'TextArea' || kind === 'Label')) text.htmlText = String(value ?? '');
      else text.text = String(value ?? '');
      text.wordWrap = kind === 'TextArea';
      text.selectable = false;
      text.width = Math.max(1, width);
      text.height = Math.max(1, height);
      text.x = x - w / 2;
      text.y = y - h / 2;
      this.addChild(text);
    };
    const centered = (value, x = 2, width = w - 4, align = 'center') =>
      label(value, x, Math.max(0, (h - 18) / 2), width, 18, align);
    const rows = choiceItems(p);
    const selected = Number(p.selectedIndex ?? -1);
    const rowH = Math.max(8, Number(p.rowHeight) || 19);
    const fraction = (v, min, max) => Math.max(0, Math.min(1, (Number(v) - min) / (max - min || 1)));
    const picture = (source, x, y, width, height, fit = true) => {
      const image = source && this.resolveBitmap?.(source);
      if (!image || width <= 0 || height <= 0) return false;
      const scale = fit ? Math.min(width / image.naturalWidth, height / image.naturalHeight) : 1;
      const drawWidth = Math.min(width, image.naturalWidth * scale);
      const drawHeight = Math.min(height, image.naturalHeight * scale);
      const left = x + (fit ? (width - drawWidth) / 2 : 0) - w / 2;
      const top = y + (fit ? (height - drawHeight) / 2 : 0) - h / 2;
      g.lineStyle();
      g.beginBitmapFill(image, new Matrix(scale, 0, 0, scale, left, top), false, true);
      g.drawRect(left, top, drawWidth, drawHeight);
      g.endFill();
      return true;
    };
    if (kind === 'Label') {
      // A transparent face makes the whole label selectable.
      g.beginFill(paper, 0);
      g.drawRect(-w / 2, -h / 2, w, h);
      g.endFill();
      centered(p.text, 2, w - 4, 'left');
      return;
    }
    rect(
      0, 0, w, h,
      ['Button', 'CheckBox', 'RadioButton', 'Slider', 'ScrollBar', 'ProgressBar', 'MenuBar'].includes(kind) ?
        face :
        paper,
      true);
    switch (kind) {
      case 'Button': {
        if (p.selected) rect(1, 1, w - 2, h - 2, 0xcbd9e9);
        const vertical = p.labelPlacement === 'top' || p.labelPlacement === 'bottom';
        const size = Math.max(1, vertical ? Math.min(w - 4, h - 19) : Math.min(h - 4, w / 3));
        const x = vertical ? (w - size) / 2 : p.labelPlacement === 'left' ? w - size - 2 : 2;
        const y = vertical ? (p.labelPlacement === 'top' ? 18 : 1) : (h - size) / 2;
        if (!picture(p.icon, x, y, size, size)) centered(p.label);
        else if (vertical) label(p.label, 1, p.labelPlacement === 'top' ? 0 : h - 18, w - 2, 18, 'center');
        else centered(p.label, p.labelPlacement === 'left' ? 1 : size + 4, w - size - 5);
        break;
      }
      case 'CheckBox':
      case 'RadioButton': {
        const s = Math.min(15, h - 4), x = p.labelPlacement === 'left' ? w - s - 3 : 3, y = (h - s) / 2;
        if (kind === 'RadioButton') {
          g.lineStyle(1, border);
          g.beginFill(paper);
          g.drawCircle(x + s / 2 - w / 2, 0, s / 2);
          g.endFill();
          if (p.selected) {
            g.beginFill(accent);
            g.drawCircle(x + s / 2 - w / 2, 0, s / 4);
            g.endFill();
          }
        } else {
          rect(x, y, s, s, paper, true);
          if (p.selected) {
            line(x + 2, y + s / 2, x + s * .45, y + s - 3, accent, 2);
            line(x + s * .45, y + s - 3, x + s - 2, y + 2, accent, 2);
          }
        }
        centered(p.label, p.labelPlacement === 'left' ? 2 : s + 6, w - s - 8, 'left');
        break;
      }
      case 'TextInput':
      case 'TextArea':
        label(
          p.password ? '•'.repeat(String(p.text ?? '').length) : p.text, 3,
          kind === 'TextInput' ? Math.max(0, (h - 18) / 2) : 2);
        break;
      case 'ComboBox':
      case 'DateField':
      case 'NumericStepper':
        rect(w - 18, 1, 17, h - 2, face);
        centered(
          kind === 'DateField' ? p.selectedDate || 'mm/dd/yyyy' :
            kind === 'NumericStepper' ? p.value :
              optionLabel(rows[selected]),
          3, w - 22, 'left');
        centered(kind === 'NumericStepper' ? '↕' : '▾', w - 19, 17);
        break;
      case 'ProgressBar': {
        const ratio = fraction(p.percentComplete, 0, 100), width = (w - 4) * ratio;
        rect(p.direction === 'left' ? w - width - 2 : 2, 2, width, h - 4, accent);
        centered(String(p.label || '').replace('%3', String(p.percentComplete || 0)).replace('%%', '%'));
        break;
      }
      case 'ScrollBar':
      case 'Slider': {
        const scroll = kind === 'ScrollBar', vertical = scroll ? !p.horizontal : p.direction === 'vertical';
        const amount = fraction(
          scroll ? p.scrollPosition : p.value, scroll ? p.minScrollPosition : p.minimum,
          scroll ? p.maxScrollPosition : p.maximum);
        if (vertical) {
          rect(w / 2 - 2, 3, 4, h - 6, border);
          rect(2, 2 + (h - 16) * (scroll ? amount : 1 - amount), w - 4, 12, accent);
        } else {
          rect(3, h / 2 - 2, w - 6, 4, border);
          rect(2 + (w - 16) * amount, 2, 12, h - 4, accent);
        }
        break;
      }
      case 'ColorPicker':
        rect(
          4, 4, w - 8, h - 8,
          typeof p.selectedColor === 'number' ? p.selectedColor :
            parseInt(String(p.selectedColor).replace('#', ''), 16));
        break;
      case 'Alert':
      case 'Window':
        rect(1, 1, w - 2, Math.min(24, h - 2), face);
        label(p.title, 4, 3, w - 26, 18, 'left', true);
        if (p.closeButton !== false) label('×', w - 22, 3, 20, 18, 'center');
        if (!picture(p.contentPath, 2, 25, w - 4, h - 27)) label(p.text || p.contentPath, 4, 26);
        if (kind === 'Alert' && h > 55) {
          rect(w / 2 - 24, h - 25, 48, 22, face, true);
          label('OK', w / 2 - 24, h - 23, 48, 18, 'center');
        }
        break;
      case 'ScrollPane':
      case 'Loader':
        if ((kind === 'Loader' && p.autoLoad === false) ||
          !picture(p.contentPath, 2, 2, w - 4, h - 4, kind === 'Loader' && p.scaleContent !== false)) {
          label(p.contentPath || controlDefinitions[kind].label, 4, 3);
        }
        break;
      case 'DateChooser': {
        const date = p.selectedDate ? new Date(String(p.selectedDate).slice(0, 10) + 'T12:00:00') : new Date();
        if (Number.isNaN(date.getTime())) break;
        const rh = h / 8, cw = w / 7;
        rect(1, 1, w - 2, rh, face);
        label(date.toLocaleString(undefined, { month: 'long', year: 'numeric' }), 1, 1, w - 2, rh, 'center', true);
        const first = Number(p.firstDayOfWeek) || 0;
        for (let i = 0; i < 7; i++)
          label(
            (p.dayNames ?? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'])[(i + first) % 7], cw * i, rh, cw, rh,
            'center');
        const offset = (new Date(date.getFullYear(), date.getMonth(), 1).getDay() - first + 7) % 7;
        const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
        for (let d = 1; d <= days; d++) {
          const at = offset + d - 1;
          label(d, cw * (at % 7), rh * (2 + Math.floor(at / 7)), cw, rh, 'center');
        }
        break;
      }
      case 'MenuBar':
      case 'TileList': {
        const count = kind === 'MenuBar' ? Math.max(1, rows.length) : Math.max(1, Math.floor(w / 58));
        const cell = w / count;
        rows.slice(0, count * Math.ceil(h / rowH)).forEach((item, i) => {
          const x = (i % count) * cell, y = Math.floor(i / count) * rowH;
          rect(x + 1, y + 1, cell - 2, rowH - 1, i === selected ? 0xc5ddf6 : face, true);
          label(optionLabel(item), x + 1, y + 1, cell - 2, rowH - 1, 'center');
        });
        break;
      }
      case 'DataGrid': {
        const cols = p.columns?.length ? p.columns : ['label'], cell = w / cols.length;
        rect(1, 1, w - 2, rowH, face);
        cols.forEach(
          (c, i) => label(c?.headerText ?? c?.dataField ?? c, i * cell + 2, 1, cell - 3, rowH, 'left', true));
        rows.slice(0, Math.ceil(h / rowH) - 1).forEach((item, i) => {
          const y = (i + 1) * rowH;
          if (i === selected) rect(1, y, w - 2, rowH, 0xc5ddf6);
          cols.forEach(
            (c, j) => label(item?.[c?.dataField ?? c] ?? optionLabel(item), cell * j + 2, y, cell - 3, rowH));
        });
        break;
      }
      default:
        if (Array.isArray(rows))
          rows.slice(0, Math.ceil(h / rowH)).forEach((item, i) => {
            if (i === selected || kind === 'Accordion')
              rect(1, i * rowH + 1, w - 2, rowH - 1, i === selected ? 0xc5ddf6 : face);
            label(
              (kind === 'Tree' || kind === 'Accordion' ? '▸ ' : '') + optionLabel(item), 3, i * rowH + 1, w - 6,
              rowH);
          });
        break;
    }
  }
}

// Flash accesses parameters as properties on the instance.
const fields = new Set(Object.values(controlDefinitions).flatMap(item => Object.keys(item.parameters)));
for (const name of [...fields, 'selectedIndices', 'selectedItem', 'selectedData']) {
  if (name in Control.prototype) continue;
  Object.defineProperty(Control.prototype, name, {
    get() {
      return this.widget ? this.widget.getProperties()[name] : this.parameters[name];
    },
    set(value) {
      this.setParameters({ [name]: value });
    },
  });
}
