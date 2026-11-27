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

  function drawCharacter(ctx, characterId, matrix, nest) {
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
          } else {
            local[pl.depth] = {
              characterId: pl.characterId != null ? pl.characterId : (prev && prev.characterId),
              matrix: cloneMatrix(pl.matrix || (prev && prev.matrix) || identityMatrix())
            };
          }
        }
      }
      var depths = sortedDepths(local);
      for (var d = 0; d < depths.length; d++) {
        var entry = local[depths[d]];
        if (!entry || entry.characterId == null) continue;
        var childMat = mulMatrix(m, entry.matrix || identityMatrix());
        drawCharacter(ctx, entry.characterId, childMat, (nest | 0) + 1);
      }
      return;
    }

    if (info.type === 'shape') {
      _stubCounts.shape = (_stubCounts.shape || 0) + 1;
      drawShapePaths(ctx, info, m);
      return;
    }

    if (info.type === 'button') {
      if (info.buttonUp && info.buttonUp.characterId != null) {
        var bm = mulMatrix(m, info.buttonUp.matrix || identityMatrix());
        drawCharacter(ctx, info.buttonUp.characterId, bm, (nest | 0) + 1);
      } else {
        _stubCounts.button = (_stubCounts.button || 0) + 1;
      }
      return;
    }

    // text / other — still stubbed
    if (info.type === 'text' || info.type === 'other') {
      _stubCounts[info.type] = (_stubCounts[info.type] || 0) + 1;
      return;
    }
  }

  var _stubCounts = Object.create(null);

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
        return pat || 'rgba(128,128,128,0.5)';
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

  function renderDisplayList(ctx) {
    if (!ctx) return;
    _stubCounts = Object.create(null);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    var depths = sortedDepths(displayList);
    for (var i = 0; i < depths.length; i++) {
      var e = displayList[depths[i]];
      if (!e || e.characterId == null) continue;
      drawCharacter(ctx, e.characterId, e.matrix, 0);
    }
    var shapes = _stubCounts.shape || 0;
    var bitmaps = _stubCounts.bitmap || 0;
    var pending = (_stubCounts.button || 0) + (_stubCounts.text || 0) + (_stubCounts.other || 0);
    var label = (FRAMES[timeline.frame] && FRAMES[timeline.frame].label) || '';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(0, 0, STAGE_WIDTH, 22);
    ctx.fillStyle = '#c8c8c8';
    ctx.font = '12px monospace';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      'scene ' + ((timeline.frame | 0) + 1) + '/' + FRAME_COUNT +
        (label ? (' \"' + label + '\"') : '') +
        (timeline.playing ? ' play' : ' stop') +
        '  shapes ' + shapes +
        '  bitmaps ' + bitmaps +
        (pending ? ('  stub ' + pending) : ''),
      8,
      11
    );
  }

  function runFrameScripts(fi) {
    var list = FRAME_SCRIPTS[fi];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      if (typeof runClipScript === 'function') runClipScript(root, list[i]);
      else {
        try { list[i].call(root); } catch (_) {}
      }
    }
  }

  function runSpriteFrameScripts(spriteId, fi) {
    var byFrame = SPRITE_FRAME_SCRIPTS[spriteId];
    if (!byFrame) return;
    var list = byFrame[fi];
    if (!list || !list.length) return;
    var mc = typeof _clip === 'function' ? _clip(spriteId) : root;
    for (var i = 0; i < list.length; i++) {
      if (typeof runClipScript === 'function') runClipScript(mc, list[i]);
      else {
        try { list[i].call(mc); } catch (_) {}
      }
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
  }

  var timeline = {
    frame: 0,
    // playing = main *scene* timeline advances. Games call stop() on menu/game scenes —
    // that must NOT kill the heartbeat (sprites + onEnterFrame keep running).
    playing: false,
    loop: false, // scene timelines do not loop; use gotoAndPlay between labels
    _timer: null,
    /** Start FPS heartbeat (sprites + enterFrame + optional main advance). */
    start: function () {
      var self = this;
      if (self._timer) return;
      var interval = Math.max(16, Math.round(1000 / FRAME_RATE));
      self._timer = setInterval(function () { self.tick(); }, interval);
    },
    play: function () {
      this.playing = true;
      this.start();
    },
    stop: function () {
      // Stop main scene playhead only — keep heartbeat alive.
      this.playing = false;
      this.start();
    },
    gotoAndPlay: function (f) {
      this.frame = resolveFrame(f);
      this.rebuild();
      this.enterFrameScripts();
      this.play();
      this.render();
    },
    gotoAndStop: function (f) {
      this.frame = resolveFrame(f);
      this.rebuild();
      this.enterFrameScripts();
      this.stop();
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
    },
    /** Run root DoAction for the current scene frame (once on land). */
    enterFrameScripts: function () {
      syncRootFrame();
      try {
        runFrameScripts(this.frame | 0);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: frame scripts', err && err.message ? err.message : err);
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
      // 2) Always: sprite animations + onEnterFrame + paint
      try { advanceSprites(); } catch (_) {}
      try {
        if (typeof _enterFrameAll === 'function') _enterFrameAll();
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
