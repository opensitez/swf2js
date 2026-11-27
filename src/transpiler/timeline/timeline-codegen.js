/**
 * @fileoverview Emit browser timeline + display-list runtime JS.
 *
 * SWF timelines are FPS keyframes: each ShowFrame is one frame at FRAME_RATE.
 * Classic tweens are already baked by the authoring tool into per-frame PlaceObject
 * moves — we replay those deltas (or land on an absolute rebuild) at the SWF rate.
 * Root DoAction scripts are registered into FRAME_SCRIPTS[frame] and run on enter.
 */

/**
 * @param {{ frames: object[], characters: Record<string, object> }} displayList
 * @param {object} opts
 * @param {number} opts.frameRate
 * @param {number} opts.frameCount - SWF header frame count (fallback)
 * @param {number} opts.stageW
 * @param {number} opts.stageH
 * @param {string} opts.backgroundColor
 * @returns {string} JS source (no IIFE wrapper) defining timeline, displayList, helpers
 */
export function generateTimelineEngine(displayList, opts) {
  const frames = displayList.frames || [];
  const characters = displayList.characters || {};
  const frameCount = Math.max(1, frames.length || opts.frameCount || 1);

  const framesLit = JSON.stringify(frames);
  const charsLit = JSON.stringify(characters);

  return `
  var FRAMES = ${framesLit};
  var CHARACTERS = ${charsLit};
  var FRAME_COUNT = ${frameCount};
  // Per-frame AVM1 scripts (root timeline). Filled by transpiled DoAction registrations.
  var FRAME_SCRIPTS = [];
  // spriteId → array of frame → script fns
  var SPRITE_FRAME_SCRIPTS = Object.create(null);

  var displayList = Object.create(null); // depth → { characterId, matrix, name }

  function identityMatrix() {
    return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  }

  function cloneMatrix(m) {
    if (!m) return identityMatrix();
    return { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx, ty: m.ty };
  }

  function mulMatrix(m1, m2) {
    // m1 then m2 (apply m2 in m1's space): out = m1 * m2
    return {
      a: m1.a * m2.a + m1.c * m2.b,
      b: m1.b * m2.a + m1.d * m2.b,
      c: m1.a * m2.c + m1.c * m2.d,
      d: m1.b * m2.c + m1.d * m2.d,
      tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
      ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty
    };
  }

  function applyFrame(frame) {
    if (!frame) return;
    var i, rem = frame.removes || [], places = frame.places || [];
    for (i = 0; i < rem.length; i++) delete displayList[rem[i]];
    for (i = 0; i < places.length; i++) {
      var p = places[i];
      var depth = p.depth;
      var cur = displayList[depth];
      if (p.move && cur) {
        if (p.matrix) cur.matrix = cloneMatrix(p.matrix);
        if (p.name != null) cur.name = p.name;
        if (p.characterId != null) cur.characterId = p.characterId;
      } else {
        displayList[depth] = {
          characterId: p.characterId != null ? p.characterId : (cur && cur.characterId),
          matrix: cloneMatrix(p.matrix || (cur && cur.matrix) || identityMatrix()),
          name: p.name != null ? p.name : (cur && cur.name)
        };
      }
    }
  }

  function sortedDepths(map) {
    return Object.keys(map).map(Number).sort(function (a, b) { return a - b; });
  }

  // Independent sprite playheads (library id → { frame, playing, len }).
  // Main timeline stop() must NOT freeze these — Flash keeps clips animating.
  var spritePlay = Object.create(null);

  function ensureSpritePlay(characterId, frameCount) {
    var key = String(characterId);
    var len = Math.max(1, frameCount | 0);
    var s = spritePlay[key];
    if (!s) {
      s = spritePlay[key] = { frame: 0, playing: true, len: len };
      return s;
    }
    s.len = len;
    if (s.frame >= len) s.frame = s.frame % len;
    return s;
  }

  function advanceSprites() {
    for (var key in spritePlay) {
      var s = spritePlay[key];
      if (!s || !s.playing || s.len <= 1) continue;
      s.frame = (s.frame + 1) % s.len;
      try {
        runSpriteFrameScripts(key | 0, s.frame);
      } catch (_) {}
    }
  }

  function drawCharacter(ctx, characterId, matrix, nest, name) {
    if ((nest | 0) > 24) return;
    var info = CHARACTERS[String(characterId)];
    if (!info) return;
    var m = matrix || identityMatrix();
    var px = m.tx / 20;
    var py = m.ty / 20;

    if (info.type === 'bitmap') {
      _stubCounts.bitmap = (_stubCounts.bitmap || 0) + 1;
      var img = loaded[info.assetId != null ? info.assetId : characterId];
      if (!img) return;
      ctx.save();
      ctx.setTransform(m.a, m.b, m.c, m.d, px, py);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
      return;
    }

    if (info.type === 'sprite') {
      var frames = info.frames || [];
      if (!frames.length) return;
      var sp = ensureSpritePlay(characterId, frames.length);
      var fi = ((sp.frame | 0) % frames.length + frames.length) % frames.length;
      // Sprites store per-ShowFrame deltas; reconstruct by replaying 0..fi
      var local = Object.create(null);
      for (var f = 0; f <= fi; f++) {
        var fr = frames[f];
        if (!fr) continue;
        var rj = fr.removes || [];
        for (var r = 0; r < rj.length; r++) delete local[rj[r]];
        var pj = fr.places || [];
        for (var q = 0; q < pj.length; q++) {
          var pl = pj[q];
          var prev = local[pl.depth];
          if (pl.move && prev) {
            if (pl.matrix) prev.matrix = cloneMatrix(pl.matrix);
            if (pl.characterId != null) prev.characterId = pl.characterId;
            if (pl.name) prev.name = pl.name;
          } else {
            local[pl.depth] = {
              characterId: pl.characterId != null ? pl.characterId : (prev && prev.characterId),
              matrix: cloneMatrix(pl.matrix || (prev && prev.matrix) || identityMatrix()),
              name: pl.name || (prev && prev.name) || ''
            };
          }
        }
      }
      var depths = sortedDepths(local);
      for (var d = 0; d < depths.length; d++) {
        var entry = local[depths[d]];
        if (!entry || entry.characterId == null) continue;
        var childMat = mulMatrix(m, entry.matrix || identityMatrix());
        drawCharacter(ctx, entry.characterId, childMat, (nest | 0) + 1, entry.name || '');
      }
      return;
    }

    if (info.type === 'shape') {
      _stubCounts.shape = (_stubCounts.shape || 0) + 1;
      drawShapePaths(ctx, info, m);
      return;
    }

    if (info.type === 'button') {
      // Paint up-state art on canvas when we have it; always register HUD hit target.
      if (info.buttonUp && info.buttonUp.characterId != null) {
        var bm = mulMatrix(m, info.buttonUp.matrix || identityMatrix());
        drawCharacter(ctx, info.buttonUp.characterId, bm, (nest | 0) + 1);
      }
      _overlayItems.push({
        kind: 'button',
        characterId: characterId,
        matrix: cloneMatrix(m),
        name: name || '',
        info: info
      });
      return;
    }

    if (info.type === 'text') {
      _overlayItems.push({
        kind: 'text',
        characterId: characterId,
        matrix: cloneMatrix(m),
        name: name || '',
        info: info
      });
      return;
    }

    if (info.type === 'font') return;

    // Unknown defs — still tracked
    if (info.type === 'other') {
      _stubCounts.other = (_stubCounts.other || 0) + 1;
      return;
    }
  }

  var _stubCounts = Object.create(null);
  var _overlayItems = [];
  var _hudNodes = Object.create(null);
  var _hudRoot = null;

  function ensureHudRoot() {
    if (_hudRoot && _hudRoot.isConnected) return _hudRoot;
    if (typeof document === 'undefined') return null;
    _hudRoot = document.getElementById('stage-hud');
    return _hudRoot;
  }

  function syncHudScale() {
    var hud = ensureHudRoot();
    var canvasEl = (typeof document !== 'undefined') ? document.getElementById('stage') : null;
    if (!hud || !canvasEl) return;
    var rect = canvasEl.getBoundingClientRect();
    var sx = rect.width / Math.max(1, STAGE_WIDTH);
    var sy = rect.height / Math.max(1, STAGE_HEIGHT);
    hud.style.transform = 'scale(' + sx + ',' + sy + ')';
  }

  function overlayKey(item, index) {
    return String(item.characterId) + ':' + (item.name || '') + ':' + index;
  }

  function matrixToCss(m) {
    // Flash matrix is in twips for tx/ty; a/b/c/d are scale/skew.
    var a = m.a, b = m.b, c = m.c, d = m.d;
    var tx = (m.tx || 0) / 20;
    var ty = (m.ty || 0) / 20;
    return 'matrix(' + a + ',' + b + ',' + c + ',' + d + ',' + tx + ',' + ty + ')';
  }

  function fireHudClick(name, characterId) {
    try {
      var host = (typeof window !== 'undefined' && window.__swoof && window.__swoof.root) || null;
      var clip = null;
      if (name && host && host[name]) clip = host[name];
      if (!clip && typeof _ensureNamedClip === 'function' && name) {
        clip = _ensureNamedClip(name, characterId);
      }
      if (clip && typeof clip.onPress === 'function') {
        try { clip.onPress(); } catch (_) {}
      }
      if (clip && typeof clip.onRelease === 'function') {
        try { clip.onRelease(); } catch (_) {}
      } else if (host && name === 'playButton_mc' && typeof host.ClickPlay === 'function') {
        try { host.ClickPlay(); } catch (_) {}
      } else if (host && typeof host.ClickPlay === 'function' && name && /play|Play|start|Start/.test(name)) {
        try { host.ClickPlay(); } catch (_) {}
      }
    } catch (err) {
      if (typeof console !== 'undefined') console.warn('swoof: hud click', err && err.message ? err.message : err);
    }
  }

  function syncOverlayDom(items) {
    var hud = ensureHudRoot();
    if (!hud) return;
    syncHudScale();
    var seen = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var key = overlayKey(item, i);
      seen[key] = true;
      var el = _hudNodes[key];
      var info = item.info || {};
      var bounds = info.bounds || { x: 0, y: 0, w: 80, h: 20 };
      if (!el) {
        if (item.kind === 'button') {
          el = document.createElement('button');
          el.type = 'button';
          el.textContent = item.name ? String(item.name).replace(/_mc$/i, '') : '';
          if (!el.textContent) el.textContent = ' ';
          // If canvas already painted button art, keep hit target mostly transparent
          if (info.buttonUp) {
            el.style.background = 'transparent';
            el.style.border = 'none';
            el.setAttribute('aria-label', item.name || 'button');
          }
          el.addEventListener('click', (function (n, cid) {
            return function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              fireHudClick(n, cid);
            };
          })(item.name || '', item.characterId));
        } else if (info.editable) {
          el = document.createElement(info.multiline ? 'textarea' : 'input');
          if (!info.multiline) el.type = 'text';
          el.value = info.text || '';
        } else {
          el = document.createElement('div');
          var raw = String(info.text || '').replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
          if (info.html && raw) el.innerHTML = raw;
          else el.textContent = raw;
        }
        el.className = 'swoof-hud';
        el.dataset.swoofKey = key;
        hud.appendChild(el);
        _hudNodes[key] = el;
      }
      el.style.left = (bounds.x || 0) + 'px';
      el.style.top = (bounds.y || 0) + 'px';
      el.style.width = Math.max(8, bounds.w || 80) + 'px';
      el.style.height = Math.max(8, bounds.h || 16) + 'px';
      el.style.transform = matrixToCss(item.matrix || identityMatrix());
      el.style.transformOrigin = '0 0';
      el.style.fontSize = Math.max(8, info.fontSize || 12) + 'px';
      el.style.color = info.color || '#f0f0f0';
      // Labels must not steal clicks from button hit targets underneath.
      if (item.kind === 'text' && !info.editable) {
        el.style.pointerEvents = 'none';
        el.style.zIndex = String(500 + i);
      } else {
        el.style.pointerEvents = 'auto';
        el.style.zIndex = String(1000 + i);
      }
      if (item.kind === 'text' && !info.editable) {
        var want = info.html ? null : (info.text || '');
        if (!info.html && el.textContent !== want) el.textContent = want;
      }
      // Live instance text only when AS wrote .text (own prop) — never CLIP_DEFAULTS ''
      // or a vivified child String()'d as "[movieclip text]".
      if (item.name && typeof window !== 'undefined' && window.__swoof) {
        var inst = (window.__swoof.main && window.__swoof.main[item.name]) ||
          (window.__swoof.root && window.__swoof.root[item.name]);
        var liveText = null;
        try {
          if (inst && Object.prototype.hasOwnProperty.call(inst, 'text')) liveText = inst.text;
        } catch (_) {}
        if (!info.editable && (typeof liveText === 'string' || typeof liveText === 'number')) {
          var t = String(liveText).replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
          if (el.textContent !== t) el.textContent = t;
        }
      }
    }
    for (var k in _hudNodes) {
      if (seen[k]) continue;
      try { _hudNodes[k].remove(); } catch (_) {}
      delete _hudNodes[k];
    }
  }

  function pathFromCmds(cmds) {
    var p = new Path2D();
    if (!cmds) return p;
    for (var i = 0; i < cmds.length; i++) {
      var c = cmds[i];
      if (!c || !c.length) continue;
      var op = c[0];
      if (op === 'M') p.moveTo(c[1], c[2]);
      else if (op === 'L') p.lineTo(c[1], c[2]);
      else if (op === 'Q') p.quadraticCurveTo(c[1], c[2], c[3], c[4]);
      else if (op === 'Z') p.closePath();
    }
    return p;
  }

  function mulPoint(mat, x, y) {
    return {
      x: mat.a * x + mat.c * y + mat.tx,
      y: mat.b * x + mat.d * y + mat.ty
    };
  }

  function fillStyleFor(ctx, fill) {
    if (!fill) return 'rgba(0,0,0,0)';
    if (fill.type === 'solid') return fill.color;
    if (fill.type === 'linear' || fill.type === 'radial') {
      var m = fill.matrix || identityMatrix();
      // SWF gradient unit space ≈ (-819.2 .. 819.2) in pixels after /20
      var g;
      if (fill.type === 'linear') {
        var a = mulPoint(m, -819.2, 0);
        var b = mulPoint(m, 819.2, 0);
        g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      } else {
        var c0 = mulPoint(m, 0, 0);
        var r1 = mulPoint(m, 819.2, 0);
        var rad = Math.sqrt((r1.x - c0.x) * (r1.x - c0.x) + (r1.y - c0.y) * (r1.y - c0.y));
        g = ctx.createRadialGradient(c0.x, c0.y, 0, c0.x, c0.y, Math.max(0.01, rad));
      }
      var stops = fill.stops || [];
      for (var i = 0; i < stops.length; i++) {
        g.addColorStop(Math.max(0, Math.min(1, (stops[i].ratio | 0) / 255)), stops[i].color);
      }
      return g;
    }
    if (fill.type === 'bitmap') {
      var img = loaded[fill.bitmapId];
      if (!img) return 'rgba(128,128,128,0.5)';
      try {
        var pat = ctx.createPattern(img, fill.repeat ? 'repeat' : 'no-repeat');
        if (!pat) return 'rgba(128,128,128,0.5)';
        // SWF bitmap fill matrix maps bitmap pixels → shape space (already in px).
        var fm = fill.matrix;
        if (fm && typeof pat.setTransform === 'function') {
          try {
            pat.setTransform(new DOMMatrix([
              fm.a || 1, fm.b || 0, fm.c || 0, fm.d || 1, fm.tx || 0, fm.ty || 0
            ]));
          } catch (_) {}
        }
        _stubCounts.bmpFill = (_stubCounts.bmpFill || 0) + 1;
        return pat;
      } catch (_) {
        return 'rgba(128,128,128,0.5)';
      }
    }
    return 'rgba(0,0,0,0)';
  }

  function drawShapePaths(ctx, info, matrix) {
    var draws = info.draws || [];
    if (!draws.length) return;
    var m = matrix || identityMatrix();
    ctx.save();
    // Path coords are pixels; place matrix translate is twips
    ctx.setTransform(m.a, m.b, m.c, m.d, m.tx / 20, m.ty / 20);
    for (var i = 0; i < draws.length; i++) {
      var d = draws[i];
      if (!d || !d.path) continue;
      var path = pathFromCmds(d.path);
      if (d.fill) {
        ctx.fillStyle = fillStyleFor(ctx, d.fill);
        ctx.fill(path, d.evenOdd || info.evenOdd ? 'evenodd' : 'nonzero');
      }
      if (d.stroke) {
        ctx.strokeStyle = d.stroke.color || '#000';
        ctx.lineWidth = Math.max(0.05, d.stroke.width || 1);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }

  /** characterId → SymbolClass FQ name (from SYMBOL_CLASSES in the bundle). */
  function symbolClassNameFor(characterId) {
    if (typeof SYMBOL_CLASSES === 'undefined' || !SYMBOL_CLASSES || !SYMBOL_CLASSES.length) return null;
    var id = characterId | 0;
    for (var i = 0; i < SYMBOL_CLASSES.length; i++) {
      if (SYMBOL_CLASSES[i].id === id) return SYMBOL_CLASSES[i].name || null;
    }
    return null;
  }

  function resolveSymbolCtor(characterId) {
    var fq = symbolClassNameFor(characterId);
    if (!fq || (characterId | 0) === 0) return null;
    if (typeof resolveLinkedClass === 'function') {
      var C = resolveLinkedClass(fq);
      if (typeof C === 'function') return C;
    }
    var short = fq.split('.').pop();
    if (typeof globalThis[short] === 'function') return globalThis[short];
    return null;
  }

  function applyPlaceMatrix(clip, matrix, force) {
    if (!clip) return;
    // After scripts have moved a clip, do not clobber live x/y from PlaceObject every tick.
    if (!force && clip._swoofLiveTransform) return;
    var m = matrix || identityMatrix();
    clip.x = (m.tx || 0) / 20;
    clip.y = (m.ty || 0) / 20;
    // AVM1 scale is 100-based; PlaceObject matrix is canvas units.
    var sx = Math.sqrt((m.a || 0) * (m.a || 0) + (m.b || 0) * (m.b || 0));
    var sy = Math.sqrt((m.c || 0) * (m.c || 0) + (m.d || 0) * (m.d || 0));
    if (sx) clip.scaleX = sx * 100;
    if (sy) clip.scaleY = sy * 100;
    if (sx) clip.rotation = Math.atan2(m.b || 0, m.a || 0) * 180 / Math.PI;
  }

  /** Write scripted clip transforms back into the PlaceObject matrix used for painting. */
  function writeBackClipMatrix(entry, clip) {
    if (!entry || !clip) return;
    var rot = ((+clip.rotation || 0) * Math.PI) / 180;
    var sx = (+clip.scaleX || 100) / 100;
    var sy = (+clip.scaleY || 100) / 100;
    // Detect live transforms: any script write sets _swoofLiveTransform via Proxy set — also
    // treat deviation from the place matrix as live.
    var m = entry.matrix || identityMatrix();
    var px = (m.tx || 0) / 20, py = (m.ty || 0) / 20;
    if (!clip._swoofLiveTransform) {
      if (Math.abs((+clip.x || 0) - px) > 0.01 || Math.abs((+clip.y || 0) - py) > 0.01) {
        clip._swoofLiveTransform = true;
      }
    }
    if (!clip._swoofLiveTransform && clip._swoofDisplayDepth == null) return;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    entry.matrix = {
      a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
      tx: (+clip.x || 0) * 20, ty: (+clip.y || 0) * 20
    };
  }

  function makePlainClip(info) {
    if (info && info.type === 'text') {
      return {
        visible: true, alpha: 1, x: 0, y: 0, z: 0,
        scaleX: 1, scaleY: 1, rotation: 0, rotationZ: 0,
        text: '', htmlText: '',
        textColor: 0xffffff, selectable: false,
        parent: null,
        gotoAndStop: function () {},
        gotoAndPlay: function () {},
        play: function () {},
        stop: function () {}
      };
    }
    var builtins = (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins) || {};
    // Prefer MovieClip (has play/gotoAndStop) over bare Sprite.
    var McCtor = (typeof MovieClip !== 'undefined' && MovieClip) || builtins.MovieClip || null;
    var SpriteCtor = (typeof Sprite !== 'undefined' && Sprite) || builtins.Sprite || null;
    if (McCtor) return new McCtor();
    if (SpriteCtor) return new SpriteCtor();
    return {
      visible: true, alpha: 1, x: 0, y: 0, z: 0,
      scaleX: 1, scaleY: 1, rotation: 0, rotationZ: 0,
      parent: null,
      gotoAndStop: function () {},
      gotoAndPlay: function () {},
      play: function () {},
      stop: function () {}
    };
  }

  function createInstanceForPlace(characterId, name) {
    var info = CHARACTERS[String(characterId)];
    var clip = null;
    // AVM1: use createMovieClip so gotoAndStop/play drive spritePlay heads.
    if (typeof _ensureNamedClip === 'function' && name) {
      try { clip = _ensureNamedClip(name, characterId); } catch (_) { clip = null; }
    } else if (typeof createMovieClip === 'function') {
      try {
        clip = createMovieClip(name || ('char_' + characterId));
        if (characterId != null) {
          clip._swoofSpriteId = characterId | 0;
          if (info && info.frames && info.frames.length) {
            clip.totalFrames = info.frames.length;
            clip.framesLoaded = info.frames.length;
          }
          if (typeof ensureSpritePlay === 'function') {
            ensureSpritePlay(characterId | 0, clip.totalFrames | 0);
          }
        }
      } catch (_) { clip = null; }
    }
    if (!clip) {
      var Ctor = resolveSymbolCtor(characterId);
      if (Ctor) {
        try { clip = new Ctor(); } catch (_) { clip = null; }
      }
    }
    if (!clip) clip = makePlainClip(info);
    // Ensure timeline APIs exist even on AS3 Sprite / plain objects.
    if (typeof clip.gotoAndStop !== 'function' || typeof clip.play !== 'function') {
      attachTimelineMethods(clip, characterId);
    }
    clip._swoofNamed = true;
    if (name) clip.name = name;
    clip._swoofCharacterId = characterId;
    if (clip.visible == null) clip.visible = true;
    if (clip.alpha == null || clip.alpha === undefined) clip.alpha = 1;
    if (clip.rotationZ == null) clip.rotationZ = 0;
    if (info && info.type === 'text') {
      if (clip.text == null) clip.text = info.text || '';
      if (clip.htmlText == null) clip.htmlText = clip.text || '';
    }
    return clip;
  }

  /** Wire play/stop/goto* onto a clip using the shared spritePlay table. */
  function attachTimelineMethods(clip, characterId) {
    if (!clip) return clip;
    var id = characterId != null ? (characterId | 0) : (clip._swoofSpriteId | 0);
    if (id && clip._swoofSpriteId == null) clip._swoofSpriteId = id;
    if (typeof clip.gotoAndPlay !== 'function') {
      clip.gotoAndPlay = function (f) {
        var s = (typeof _spriteHead === 'function') ? _spriteHead(this) : null;
        if (!s && typeof ensureSpritePlay === 'function') {
          var info = CHARACTERS[String(this._swoofSpriteId)];
          var len = (info && info.frames && info.frames.length) || (this.totalFrames | 0) || 1;
          s = ensureSpritePlay(this._swoofSpriteId | 0, len);
        }
        if (!s) return;
        if (typeof _resolveClipFrame === 'function') s.frame = _resolveClipFrame(this, f);
        else s.frame = Math.max(0, (f | 0) - 1);
        s.playing = true;
        this.currentFrame = (s.frame | 0) + 1;
        if (typeof runSpriteFrameScripts === 'function') {
          try { runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0); } catch (_) {}
        }
      };
    }
    if (typeof clip.gotoAndStop !== 'function') {
      clip.gotoAndStop = function (f) {
        var s = (typeof _spriteHead === 'function') ? _spriteHead(this) : null;
        if (!s && typeof ensureSpritePlay === 'function') {
          var info = CHARACTERS[String(this._swoofSpriteId)];
          var len = (info && info.frames && info.frames.length) || (this.totalFrames | 0) || 1;
          s = ensureSpritePlay(this._swoofSpriteId | 0, len);
        }
        if (!s) return;
        if (typeof _resolveClipFrame === 'function') s.frame = _resolveClipFrame(this, f);
        else s.frame = Math.max(0, (f | 0) - 1);
        s.playing = false;
        this.currentFrame = (s.frame | 0) + 1;
        if (typeof runSpriteFrameScripts === 'function') {
          try { runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0); } catch (_) {}
        }
      };
    }
    if (typeof clip.play !== 'function') {
      clip.play = function () {
        var s = (typeof _spriteHead === 'function') ? _spriteHead(this) : null;
        if (!s && typeof ensureSpritePlay === 'function' && this._swoofSpriteId != null) {
          s = ensureSpritePlay(this._swoofSpriteId | 0, this.totalFrames | 0 || 1);
        }
        if (s) s.playing = true;
      };
    }
    if (typeof clip.stop !== 'function') {
      clip.stop = function () {
        var s = (typeof _spriteHead === 'function') ? _spriteHead(this) : null;
        if (!s && typeof ensureSpritePlay === 'function' && this._swoofSpriteId != null) {
          s = ensureSpritePlay(this._swoofSpriteId | 0, this.totalFrames | 0 || 1);
        }
        if (s) s.playing = false;
      };
    }
    return clip;
  }

  /**
   * Walk a sprite's frame-0 places and attach named + SymbolClass-linked children.
   * Nested PlaceObject names (intro_base.hero.intro_gun) and linked clips
   * (intro_glow_6 → register_glow) only exist once this tree is built.
   */
  function syncSpriteChildren(parentClip, characterId, nest) {
    if (!parentClip || nest > 12) return;
    var info = CHARACTERS[String(characterId)];
    if (!info || info.type !== 'sprite' || !info.frames || !info.frames.length) return;
    var places = (info.frames[0] && info.frames[0].places) || [];
    for (var i = 0; i < places.length; i++) {
      var p = places[i];
      if (!p || p.characterId == null) continue;
      var childInfo = CHARACTERS[String(p.characterId)];
      var linked = symbolClassNameFor(p.characterId);
      var need = !!(p.name || (linked && (p.characterId | 0) !== 0));
      if (!need) {
        // Still descend into unnamed sprites so nested names/links are found.
        if (childInfo && childInfo.type === 'sprite') {
          syncSpriteChildren(parentClip, p.characterId, (nest | 0) + 1);
        }
        continue;
      }
      var clip = null;
      if (p.name && parentClip[p.name] && parentClip[p.name]._swoofNamed) {
        clip = parentClip[p.name];
      } else {
        clip = createInstanceForPlace(p.characterId, p.name || '');
        if (p.name) parentClip[p.name] = clip;
        clip.parent = parentClip;
        if (clip.root == null) {
          clip.root = parentClip.root || parentClip;
        }
        // Only run SymbolClass frame scripts once MainTimeline is the document root
        // (register_glow / register_specular live there).
        if (typeof runAs3FrameScripts === 'function' && as3DocumentReady()) {
          try { runAs3FrameScripts(clip, 0); } catch (_) {}
        }
      }
      applyPlaceMatrix(clip, p.matrix);
      clip._swoofDepth = p.depth;
      if (childInfo && childInfo.type === 'sprite') {
        syncSpriteChildren(clip, p.characterId, (nest | 0) + 1);
      }
    }
  }

  function as3DocumentReady() {
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    return !!(main && (typeof main.register_glow === 'function' || typeof main.frame1 === 'function' || main._swoofHostTimeline));
  }

  /** Attach PlaceObject instance names onto an AS3 host (document class). */
  function syncNamedInstances(host) {
    if (!host) return;
    if (host.root == null) host.root = host;
    var depths = sortedDepths(displayList);
    for (var i = 0; i < depths.length; i++) {
      var e = displayList[depths[i]];
      if (!e || e.characterId == null) continue;
      var linked = symbolClassNameFor(e.characterId);
      if (!e.name && !(linked && (e.characterId | 0) !== 0)) continue;
      var info = CHARACTERS[String(e.characterId)];
      var clip = e.name ? host[e.name] : null;
      if (!clip || !clip._swoofNamed) {
        clip = createInstanceForPlace(e.characterId, e.name || '');
        if (e.name) host[e.name] = clip;
        clip.parent = host;
        clip.root = host;
        if (typeof runAs3FrameScripts === 'function' && as3DocumentReady()) {
          try { runAs3FrameScripts(clip, 0); } catch (_) {}
        }
      } else if (typeof clip.gotoAndStop !== 'function' || typeof clip.play !== 'function') {
        attachTimelineMethods(clip, e.characterId);
      }
      if (!clip._swoofBoundPlace) {
        applyPlaceMatrix(clip, e.matrix, true);
        clip._swoofBoundPlace = true;
      } else {
        writeBackClipMatrix(e, clip);
      }
      clip._swoofDepth = depths[i];
      clip._swoofCharacterId = e.characterId;
      if (info && info.type === 'text') {
        if (clip.text == null) clip.text = '';
        if (clip.htmlText == null) clip.htmlText = '';
      }
      if (info && info.type === 'sprite') {
        syncSpriteChildren(clip, e.characterId, 0);
      }
    }
  }

  /** Run MovieClip.addFrameScript handlers (0-based frame index). */
  function runAs3FrameScripts(mc, fi) {
    if (!mc || !mc._frameScripts) return;
    var list = mc._frameScripts[fi | 0];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i].call(mc);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: frameScript', fi, err && err.message ? err.message : err);
      }
    }
  }

  function instanceDrawState(entry) {
    var vis = true;
    var alpha = 1;
    var clip = entry && entry._clip;
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    if (!clip && entry && entry.name && main && main[entry.name]) clip = main[entry.name];
    if (clip) {
      writeBackClipMatrix(entry, clip);
      if (clip.visible === false) vis = false;
      // AVM1 alpha is 0–100; canvas wants 0–1
      if (clip.alpha != null) {
        var a = +clip.alpha;
        alpha = a > 1 ? a / 100 : a;
      }
    }
    return { visible: vis, alpha: alpha };
  }

  // Offscreen buffer: paint a full frame then blit once (reduces tear/blink vs
  // clearing the visible canvas mid-paint).
  var _paintBuf = null;
  var _paintCtx = null;
  function ensurePaintBuffer() {
    if (_paintBuf && _paintBuf.width === STAGE_WIDTH && _paintBuf.height === STAGE_HEIGHT) {
      return _paintCtx;
    }
    _paintBuf = (typeof document !== 'undefined') ? document.createElement('canvas') : null;
    if (!_paintBuf) return null;
    _paintBuf.width = STAGE_WIDTH;
    _paintBuf.height = STAGE_HEIGHT;
    _paintCtx = _paintBuf.getContext('2d');
    return _paintCtx;
  }

  function renderDisplayList(ctx) {
    if (!ctx) return;
    var dest = ctx;
    var buf = ensurePaintBuffer();
    var draw = buf || ctx;
    _stubCounts = Object.create(null);
    _overlayItems = [];
    draw.setTransform(1, 0, 0, 1, 0, 0);
    draw.globalAlpha = 1;
    draw.fillStyle = BACKGROUND;
    draw.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    var depths = sortedDepths(displayList);
    for (var i = 0; i < depths.length; i++) {
      var e = displayList[depths[i]];
      if (!e || e.characterId == null) continue;
      var st = instanceDrawState(e);
      if (!st.visible || st.alpha <= 0) continue;
      draw.globalAlpha = st.alpha > 0 ? st.alpha : 0;
      drawCharacter(draw, e.characterId, e.matrix, 0, e.name || '');
      draw.globalAlpha = 1;
      // Named sprites used as buttons (playButton_mc, navi, …) need HUD hit targets
      // even though their art is painted via nested shapes.
      if (e.name) {
        var einfo = CHARACTERS[String(e.characterId)];
        if (einfo && einfo.type === 'sprite') {
          _overlayItems.push({
            kind: 'button',
            characterId: e.characterId,
            matrix: cloneMatrix(e.matrix || identityMatrix()),
            name: e.name,
            info: {
              bounds: einfo.bounds || { x: 0, y: 0, w: 140, h: 48 },
              buttonUp: true, // transparent hit — art already on canvas
              text: e.name
            }
          });
        }
      }
    }
    // AS3 stage tree (Plazma etc.) — drawn on top of PlaceObject list
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage && __swoof_swflib.renderDisplayTree) {
        draw.setTransform(1, 0, 0, 1, 0, 0);
        __swoof_swflib.renderDisplayTree(draw, __swoof_swflib.stage, 0);
      }
    } catch (_) {}

    var shapes = _stubCounts.shape || 0;
    var bitmaps = _stubCounts.bitmap || 0;
    var bmpFills = _stubCounts.bmpFill || 0;
    var other = _stubCounts.other || 0;
    var hudN = _overlayItems.length;
    var label = (FRAMES[timeline.frame] && FRAMES[timeline.frame].label) || '';
    var stageKids = 0;
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
        stageKids = __swoof_swflib.stage.numChildren | 0;
      }
    } catch (_) {}
    draw.setTransform(1, 0, 0, 1, 0, 0);
    draw.globalAlpha = 1;
    draw.fillStyle = 'rgba(0,0,0,0.65)';
    draw.fillRect(0, 0, STAGE_WIDTH, 22);
    draw.fillStyle = '#c8c8c8';
    draw.font = '12px monospace';
    draw.textBaseline = 'middle';
    draw.fillText(
      't' + (timeline._ticks | 0) +
        '  scene ' + ((timeline.frame | 0) + 1) + '/' + FRAME_COUNT +
        (label ? (' \"' + label + '\"') : '') +
        (timeline.playing ? ' play' : ' stop') +
        '  draws ' + shapes +
        '  bmp ' + bitmaps +
        (bmpFills ? ('  bmpFill ' + bmpFills) : '') +
        '  stageKids ' + stageKids +
        (hudN ? ('  hud ' + hudN) : '') +
        (other ? ('  miss ' + other) : ''),
      8,
      11
    );
    if (buf && dest !== draw) {
      dest.setTransform(1, 0, 0, 1, 0, 0);
      dest.globalAlpha = 1;
      dest.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      dest.drawImage(_paintBuf, 0, 0);
    }
    try { syncOverlayDom(_overlayItems); } catch (_) {}
  }

  function playFrameSounds(fi) {
    var fr = FRAMES[fi];
    if (!fr || !fr.sounds || !fr.sounds.length) return;
    var play = (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.playSound) || null;
    for (var i = 0; i < fr.sounds.length; i++) {
      try {
        if (play) play(fr.sounds[i], 1);
        else if (loaded[fr.sounds[i]]) {
          var a = loaded[fr.sounds[i]].cloneNode ? loaded[fr.sounds[i]].cloneNode(true) : loaded[fr.sounds[i]];
          var p = a.play && a.play();
          if (p && p.catch) p.catch(function () {});
        }
      } catch (_) {}
    }
  }

  function runFrameScripts(fi) {
    playFrameSounds(fi);
    var list = FRAME_SCRIPTS[fi];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      if (typeof runClipScript === 'function') runClipScript(root, list[i]);
      else {
        try { list[i].call(root); } catch (_) {}
      }
    }
  }

  // Re-entrancy guard: gotoAndPlay from inside a frame script must not
  // infinitely re-enter the same sprite's scripts (label→frame0 bugs, loops).
  var _spriteScriptDepth = 0;
  var _spriteScriptRunning = Object.create(null);

  function runSpriteFrameScripts(spriteId, fi) {
    var byFrame = SPRITE_FRAME_SCRIPTS[spriteId];
    if (!byFrame) return;
    var list = byFrame[fi];
    if (!list || !list.length) return;
    var key = String(spriteId) + ':' + (fi | 0);
    if (_spriteScriptRunning[key] || _spriteScriptDepth > 8) return;
    _spriteScriptRunning[key] = true;
    _spriteScriptDepth++;
    var mc = typeof _clip === 'function' ? _clip(spriteId) : root;
    try {
      for (var i = 0; i < list.length; i++) {
        if (typeof runClipScript === 'function') runClipScript(mc, list[i]);
        else {
          try { list[i].call(mc); } catch (_) {}
        }
      }
    } finally {
      _spriteScriptDepth--;
      delete _spriteScriptRunning[key];
    }
  }

  /** Flash frame numbers are 1-based; internal index is 0-based. */
  function resolveFrame(f) {
    if (typeof f === 'string') {
      for (var i = 0; i < FRAMES.length; i++) {
        if (FRAMES[i] && FRAMES[i].label === f) return i;
      }
      return timeline.frame | 0;
    }
    var n = f | 0;
    // Treat 1..FRAME_COUNT as Flash 1-based; allow 0 as internal first frame.
    if (n >= 1 && n <= FRAME_COUNT) return n - 1;
    if (n < 0) return 0;
    return ((n % FRAME_COUNT) + FRAME_COUNT) % FRAME_COUNT;
  }

  function syncRootFrame() {
    if (typeof root !== 'undefined' && root) {
      root.currentFrame = (timeline.frame | 0) + 1;
      root.totalFrames = FRAME_COUNT;
    }
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    if (main) {
      main.currentFrame = (timeline.frame | 0) + 1;
      main.totalFrames = FRAME_COUNT;
      if (main.framesLoaded < FRAME_COUNT) main.framesLoaded = FRAME_COUNT;
    }
  }

  var timeline = {
    frame: 0,
    // playing = main *scene* timeline advances. Games call stop() on menu/game scenes —
    // that must NOT kill the heartbeat (sprites + onEnterFrame keep running).
    playing: false,
    loop: false, // scene timelines do not loop; use gotoAndPlay between labels
    _timer: null,
    _ticks: 0,
    /** Start FPS heartbeat (sprites + enterFrame + optional main advance). */
    start: function () {
      var self = this;
      if (self._timer) return;
      // rAF + accum keeps paint vsync-aligned (less blink than setInterval) while
      // still advancing at the SWF frame rate.
      var frameMs = Math.max(1, 1000 / (FRAME_RATE || 30));
      var acc = 0;
      var last = 0;
      function pump(now) {
        self._timer = requestAnimationFrame(pump);
        if (!last) { last = now; return; }
        var dt = now - last;
        last = now;
        if (dt > 250) dt = 250; // avoid spiral after tab background
        acc += dt;
        // Cap catch-up so a long stall can't freeze the page for seconds.
        var steps = 0;
        while (acc >= frameMs && steps < 3) {
          acc -= frameMs;
          steps++;
          self.tick();
        }
        if (steps === 0 && self._needPaint) {
          self._needPaint = false;
          try { self.render(); } catch (_) {}
        }
      }
      self._timer = requestAnimationFrame(pump);
    },
    play: function () {
      this.playing = true;
      this.start();
      var main = window.__swoof && window.__swoof.main;
      if (main) main._playing = true;
    },
    stop: function () {
      // Stop main scene playhead only — keep heartbeat alive.
      this.playing = false;
      this.start();
      var main = window.__swoof && window.__swoof.main;
      if (main) main._playing = false;
    },
    gotoAndPlay: function (f) {
      this.frame = resolveFrame(f);
      this.rebuild();
      // Play *before* frame scripts so a scripted stop() on the landed
      // frame wins (Flash: gotoAndPlay → run frame → stop sticks).
      this.playing = true;
      this.start();
      var mainP = window.__swoof && window.__swoof.main;
      if (mainP) mainP._playing = true;
      this.enterFrameScripts();
      this.render();
    },
    gotoAndStop: function (f) {
      this.frame = resolveFrame(f);
      this.rebuild();
      this.playing = false;
      this.start();
      var mainS = window.__swoof && window.__swoof.main;
      if (mainS) mainS._playing = false;
      this.enterFrameScripts();
      this.render();
    },
    rebuild: function () {
      // Clear in place so window.__swoof.displayList keeps the same reference
      for (var k in displayList) delete displayList[k];
      var target = this.frame | 0;
      for (var i = 0; i <= target && i < FRAMES.length; i++) applyFrame(FRAMES[i]);
      // Ensure on-stage sprites have playheads (and frame-0 scripts once)
      var depths = sortedDepths(displayList);
      for (var d = 0; d < depths.length; d++) {
        var e = displayList[depths[d]];
        if (!e || e.characterId == null) continue;
        var info = CHARACTERS[String(e.characterId)];
        if (!info || info.type !== 'sprite') continue;
        var sp = ensureSpritePlay(e.characterId, (info.frames && info.frames.length) || 1);
        if (sp._booted) continue;
        sp._booted = true;
        try { runSpriteFrameScripts(e.characterId, sp.frame | 0); } catch (_) {}
      }
      var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
      if (main) syncNamedInstances(main);
    },
    /** Run root DoAction + AS3 addFrameScript for the current scene frame. */
    enterFrameScripts: function () {
      syncRootFrame();
      // One host only: document class (AS3) wins when present — never sync onto the
      // plain timeline root first or SymbolClass scripts call root.register_glow
      // before MainTimeline exists.
      var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
      var host = main || ((typeof root !== 'undefined' && root) ? root : null);
      try {
        if (host) syncNamedInstances(host);
      } catch (_) {}
      try {
        runFrameScripts(this.frame | 0);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: frame scripts', err && err.message ? err.message : err);
      }
      if (main) {
        try { runAs3FrameScripts(main, this.frame | 0); } catch (_) {}
      }
    },
    /** Boot/land helper: scripts then paint. */
    enter: function () {
      this.enterFrameScripts();
      try {
        if (typeof _enterFrameAll === 'function') _enterFrameAll();
      } catch (err3) {
        if (typeof console !== 'undefined') console.warn('swoof: enterFrame', err3 && err3.message ? err3.message : err3);
      }
      try { this.render(); } catch (err4) {
        if (typeof console !== 'undefined') console.warn('swoof: render', err4 && err4.message ? err4.message : err4);
      }
    },
    tick: function () {
      this._ticks = (this._ticks | 0) + 1;
      // 1) Advance main scene timeline only while playing
      if (this.playing) {
        var last = FRAME_COUNT - 1;
        if (this.frame >= last) {
          if (this.loop) {
            this.frame = 0;
            this.rebuild();
            this.enterFrameScripts();
          } else {
            this.playing = false; // end of scenes — do not loop
          }
        } else {
          this.frame = this.frame + 1;
          this.rebuild();
          this.enterFrameScripts();
        }
      }
      // 2) Always: sprite animations + onEnterFrame + AS3 beacon + paint
      try { advanceSprites(); } catch (_) {}
      try {
        if (typeof _enterFrameAll === 'function') _enterFrameAll();
      } catch (_) {}
      try {
        if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.pulseFrameEvents) {
          __swoof_swflib.pulseFrameEvents();
        }
      } catch (_) {}
      try { this.render(); } catch (_) {}
    },
    render: function () {
      renderDisplayList(ctx);
    }
  };

  // Prime display list for frame 0 (scripts run from boot via timeline.enter)
  timeline.rebuild();
`.trim();
}
