  function ContextMenuBuiltInItems() {
    this.forwardAndBack = this.loop = this.play = this.print = this.quality = this.rewind = this.save = this.zoom = true;
  }

  function ContextMenu() {
    EventDispatcher.call(this);
    this.customItems = [];
    this.builtInItems = new ContextMenuBuiltInItems();
  }
  ContextMenu.prototype = Object.create(EventDispatcher.prototype);
  ContextMenu.prototype.constructor = ContextMenu;
  ContextMenu.isSupported = typeof document !== 'undefined';
  ContextMenu.prototype.hideBuiltInItems = function () {
    for (var name in this.builtInItems) this.builtInItems[name] = false;
  };
  ContextMenu.prototype.clone = function () {
    var menu = new ContextMenu();
    Object.assign(menu.builtInItems, this.builtInItems);
    menu.customItems = this.customItems.map(function (item) { return item && typeof item.clone === 'function' ? item.clone() : item; });
    return menu;
  };

  function ContextMenuItem(caption, separatorBefore, enabled, visible) {
    EventDispatcher.call(this);
    if (typeof caption === 'function' || (caption == null && typeof separatorBefore === 'string')) {
      this.onSelect = caption;
      this.caption = separatorBefore || '';
      this.separatorBefore = false;
    } else {
      this.caption = caption == null ? '' : String(caption);
      this.separatorBefore = !!separatorBefore;
    }
    this.enabled = enabled !== false;
    this.visible = visible !== false;
  }
  ContextMenuItem.prototype = Object.create(EventDispatcher.prototype);
  ContextMenuItem.prototype.constructor = ContextMenuItem;
  ContextMenuItem.prototype.clone = function () {
    return new ContextMenuItem(this.caption, this.separatorBefore, this.enabled, this.visible);
  };

  var activeContextMenu = null;
  function closeContextMenu(restoreFocus) {
    if (!activeContextMenu) return;
    var previous = activeContextMenu;
    activeContextMenu = null;
    document.removeEventListener('pointerdown', previous.outside, true);
    if (typeof window !== 'undefined') {
      window.removeEventListener?.('blur', previous.dismiss);
      window.removeEventListener?.('resize', previous.dismiss);
    }
    previous.element.remove();
    if (restoreFocus) previous.focus?.focus?.({ preventScroll: true });
  }

  function openContextMenu(canvas, event, menu, owner, mouseTarget, avm1) {
    if (typeof document === 'undefined' || !document.body || !document.createElement) return false;
    closeContextMenu(false);
    try {
      if (avm1) menu.onSelect?.(owner, menu);
      else menu.dispatchEvent(new ContextMenuEvent(ContextMenuEvent.MENU_SELECT, false, false, mouseTarget, owner));
    } catch (error) { if (typeof console !== 'undefined') console.warn('swoof: context menu', error); }

    var rows = [], defaultRows = [], captions = new Set();
    var timeline = global.__swoof?.timeline;
    var defaults = menu.builtInItems || {};
    function builtIn(name, caption, select, checked) {
      if (defaults[name]) defaultRows.push({ caption: caption, select: select, checked: checked });
    }
    if (timeline) {
      builtIn('play', 'Play', function () { if (timeline.playing) timeline.stop(); else timeline.play(); }, !!timeline.playing);
      builtIn('loop', 'Loop', function () { timeline.loop = !timeline.loop; }, !!timeline.loop);
      builtIn('rewind', 'Rewind', function () { timeline.gotoAndStop(1); });
      var forwardAndBack = avm1 ? 'forward_back' : 'forwardAndBack';
      builtIn(forwardAndBack, 'Forward', function () { timeline.nextFrame(); });
      builtIn(forwardAndBack, 'Back', function () { timeline.prevFrame(); });
    }
    if (defaults.quality) {
      for (var quality of ['low', 'medium', 'high']) {
        defaultRows.push({ caption: quality[0].toUpperCase() + quality.slice(1) + ' quality', checked: stageSingleton.quality === quality,
          select: (function (value) { return function () { stageSingleton.quality = value; }; })(quality) });
      }
    }
    function captionKey(caption) { return caption.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
    for (var row of defaultRows) captions.add(captionKey(row.caption));
    for (var item of Array.isArray(menu.customItems) ? menu.customItems : []) {
      if (rows.length >= 15) break;
      if (!item) continue;
      var caption = String(item.caption ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
      if (!caption || caption.length > 100) continue;
      var key = captionKey(caption);
      if (key && captions.has(key)) continue;
      captions.add(key);
      if (item.visible === false) continue;
      rows.push({ caption: caption, disabled: item.enabled === false, separator: item.separatorBefore,
        select: (function (selected) { return function () {
          if (avm1) selected.onSelect?.(owner, selected);
          else selected.dispatchEvent?.(new ContextMenuEvent(ContextMenuEvent.MENU_ITEM_SELECT, false, false, mouseTarget, owner));
        }; })(item) });
    }
    if (rows.length && defaultRows.length) defaultRows[0].separator = true;
    rows.push(...defaultRows);
    if (!rows.length) return false;

    var element = document.createElement('div'), buttons = [];
    element.setAttribute('role', 'menu');
    element.setAttribute('aria-label', 'Game commands');
    element.tabIndex = -1;
    Object.assign(element.style, { position: 'fixed', zIndex: '2147483647', padding: '4px', color: '#171717', background: '#fff',
      border: '1px solid #aaa', borderRadius: '4px', boxShadow: '0 4px 14px #0004', font: '13px system-ui',
      maxWidth: 'calc(100vw - 8px)', maxHeight: 'calc(100vh - 8px)', overflow: 'auto' });
    function addRow(row) {
      if (row.separator && element.children.length) {
        var separator = document.createElement('hr');
        separator.setAttribute('role', 'separator');
        Object.assign(separator.style, { border: '0', borderTop: '1px solid #ddd', margin: '3px 0' });
        element.appendChild(separator);
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.disabled = !!row.disabled;
      button.setAttribute('role', row.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (row.checked !== undefined) button.setAttribute('aria-checked', String(row.checked));
      button.textContent = row.checked ? '✓  ' + row.caption : row.caption;
      Object.assign(button.style, { display: 'block', width: '100%', padding: '5px 12px', textAlign: 'left', font: 'inherit',
        background: 'transparent', border: '0', color: row.disabled ? '#777' : 'inherit', overflowWrap: 'anywhere' });
      button.addEventListener('click', function () {
        closeContextMenu(true);
        try { row.select(); } catch (error) { if (typeof console !== 'undefined') console.warn('swoof: context menu item', error); }
      });
      button.addEventListener('pointerenter', function () { if (!button.disabled) button.focus({ preventScroll: true }); });
      element.appendChild(button);
      if (!button.disabled) buttons.push(button);
    }
    rows.forEach(addRow);
    element.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') { closeContextMenu(true); return; }
      var index = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') closeContextMenu(true);
      else if (e.key === 'Home') buttons[0]?.focus();
      else if (e.key === 'End') buttons[buttons.length - 1]?.focus();
      else if (e.key === 'ArrowDown') buttons[(index + 1) % buttons.length]?.focus();
      else if (e.key === 'ArrowUp') buttons[(Math.max(index, 0) - 1 + buttons.length) % buttons.length]?.focus();
      else return;
      e.preventDefault();
    });
    var before = document.activeElement;
    var stageBounds = canvas.getBoundingClientRect();
    var keyboard = event.button !== 2 && !event.clientX && !event.clientY;
    var left = keyboard ? stageBounds.left + stageBounds.width / 2 : event.clientX;
    var top = keyboard ? stageBounds.top + stageBounds.height / 2 : event.clientY;
    document.body.appendChild(element);
    var bounds = element.getBoundingClientRect();
    element.style.left = Math.max(0, Math.min(left || 0, (global.innerWidth || stageBounds.right) - bounds.width)) + 'px';
    element.style.top = Math.max(0, Math.min(top || 0, (global.innerHeight || stageBounds.bottom) - bounds.height)) + 'px';
    var outside = function (e) { if (!element.contains(e.target)) closeContextMenu(false); };
    var dismiss = function () { closeContextMenu(false); };
    activeContextMenu = { element: element, focus: before === document.body ? canvas : before, outside: outside, dismiss: dismiss };
    document.addEventListener('pointerdown', outside, true);
    if (typeof window !== 'undefined') {
      window.addEventListener?.('blur', dismiss);
      window.addEventListener?.('resize', dismiss);
    }
    (buttons[0] || element).focus({ preventScroll: true });
    event.preventDefault();
    return true;
  }

  // AS2 Color (timeline tint) — not installed on globalThis; AVM2 games often
  // define their own `class Color extends ColorTransform`.
  function As2Color(target) {
    this._target = target && typeof target === 'object' ? target : null;
  }
  As2Color.prototype.setRGB = function (rgb) {
    if (!this._target) return;
    var transform = this._currentTransform();
    transform.color = rgb;
    this._applyTransform(transform);
  };
  As2Color.prototype.getRGB = function () {
    if (this._target) return this._currentTransform().color;
  };
  As2Color.prototype._currentTransform = function () {
    var target = this._target;
    var color = target._swoofAvm1ColorTransform || target.transform?._colorTransform || target.colorTransform;
    return color ? copyColorTransform(color) : new ColorTransform();
  };
  As2Color.prototype._applyTransform = function (transform) {
    var target = this._target;
    target._swoofAvm1ColorTransform = transform;
    if (!target.transform) target.transform = new Transform();
    if (target.transform._owner !== target) target.transform.colorTransform = transform;
    target.colorTransform = transform;
  };
  As2Color.prototype.setTransform = function (value) {
    if (!this._target || !value) return;
    if (value instanceof ColorTransform) {
      this._applyTransform(copyColorTransform(value));
      return;
    }
    var transform = this._currentTransform();
    var channels = ['red', 'green', 'blue', 'alpha'];
    var components = ['r', 'g', 'b', 'a'];
    for (var i = 0; i < channels.length; i++) {
      var mult = components[i] + 'a', offset = components[i] + 'b';
      if (Object.prototype.hasOwnProperty.call(value, mult)) {
        transform[channels[i] + 'Multiplier'] = (+value[mult] * 256 / 100 << 16 >> 16) / 256;
      }
      if (Object.prototype.hasOwnProperty.call(value, offset)) {
        transform[channels[i] + 'Offset'] = +value[offset] << 16 >> 16;
      }
    }
    this._applyTransform(transform);
  };
  As2Color.prototype.getTransform = function () {
    if (!this._target) return undefined;
    var color = this._currentTransform();
    return {
      ra: color.redMultiplier * 100, rb: color.redOffset,
      ga: color.greenMultiplier * 100, gb: color.greenOffset,
      ba: color.blueMultiplier * 100, bb: color.blueOffset,
      aa: color.alphaMultiplier * 100, ab: color.alphaOffset,
    };
  };

