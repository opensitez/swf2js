// Serialized into swflib.js. Movie-specific lexical bindings are supplied by
// the generated script installer, while playback runs in this shared runtime.
export function installMovieRuntime(runtime, global) {
  runtime.installMovieNetwork();
  const document = global.document;
  const window = global.window || global;
  const fontLoads = new Map();

  function readClassicAsset(path, property, kind) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = path;
      script.onload = () => {
        const value = script[property];
        script.remove();
        resolve(value);
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('Unable to load compiled ' + kind + ': ' + path));
      };
      document.head.appendChild(script);
    });
  }

  function loadMovieFont(asset) {
    if (typeof global.FontFace !== 'function' || typeof document.fonts?.add !== 'function') return null;
    const key = `${asset.family}:${!!asset.bold}:${!!asset.italic}`;
    if (!fontLoads.has(key)) {
      fontLoads.set(key, readClassicAsset(asset.path, '_swoofFontBytes', 'font').then(data => {
        const bytes = Uint8Array.from(global.atob(data), byte => byte.charCodeAt(0));
        const face = new global.FontFace(asset.family, bytes, {
          weight: asset.bold ? 'bold' : 'normal', style: asset.italic ? 'italic' : 'normal',
        });
        return face.load().then(() => {
          document.fonts.add(face);
          return { family: asset.family, bold: asset.bold, italic: asset.italic };
        });
      }).catch(() => {
        fontLoads.delete(key);
        return null;
      }));
    }
    return fontLoads.get(key);
  }

  function loadMovieAssets(assets, loaded) {
    // Visual assets block the first paint. Audio loads in the background.
    const visualPromises = [];
    for (const asset of assets) {
      if (!asset.path) {
        loaded[asset.id] = null;
      } else if (asset.type === 'font') {
        visualPromises.push(Promise.resolve(loadMovieFont(asset)).then(font => { loaded[asset.id] = font; }));
      } else if (asset.type === 'bitmap') {
        visualPromises.push(new Promise(resolve => {
          function finish(source, useMaskCoverage) {
            if (source && useMaskCoverage && asset.maskCoverage != null) source._swoofMaskCoverage = asset.maskCoverage;
            loaded[asset.id] = source;
            resolve();
          }
          const image = new global.Image();
          if (runtime.needsMovieAssetCors(asset.path)) image.crossOrigin = 'anonymous';
          image.onload = () => {
            if (!asset.alphaPath) {
              finish(image, true);
              return;
            }
            const alpha = new global.Image();
            if (image.crossOrigin) alpha.crossOrigin = image.crossOrigin;
            alpha.onload = () => {
              const canvas = document.createElement('canvas');
              canvas.width = image.naturalWidth || image.width;
              canvas.height = image.naturalHeight || image.height;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(image, 0, 0);
                ctx.globalCompositeOperation = 'destination-in';
                ctx.drawImage(alpha, 0, 0, canvas.width, canvas.height);
                ctx.globalCompositeOperation = 'source-over';
              }
              finish(ctx ? canvas : image, !!ctx);
            };
            alpha.onerror = () => finish(image, false);
            alpha.src = asset.alphaPath;
          };
          image.onerror = () => finish(null, false);
          image.src = asset.path;
        }));
      } else if (asset.type === 'audio' && asset.encoding === 'adpcm') {
        // ADPCM stays compressed on disk. Decode it to WAV before the first frame so every
        // audio element and clone sees a playable source.
        const audio = new global.Audio();
        audio.preload = 'auto';
        loaded[asset.id] = audio;
        visualPromises.push(readClassicAsset(asset.path, '_swoofAudio', 'audio').then(data => {
          const wav = runtime.decodeAdpcmAudio(data);
          const url = global.URL.createObjectURL(new global.Blob([wav], { type: 'audio/wav' }));
          asset.path = url;
          audio.addEventListener('error', () => { loaded[asset.id] = null; });
          audio.src = url;
        }).catch(() => { loaded[asset.id] = null; }));
      } else if (asset.type === 'audio') {
        try {
          const audio = new global.Audio();
          audio.preload = 'auto';
          if (runtime.needsMovieAssetCors(asset.path)) audio.crossOrigin = 'anonymous';
          loaded[asset.id] = audio;
          audio.addEventListener('error', () => { loaded[asset.id] = null; });
          audio.src = asset.path;
        } catch (_) {
          loaded[asset.id] = null;
        }
      }
    }
    return Promise.all(visualPromises);
  }

  function registerEmbeddedMovie(base64, path, length, version, getBinaryPayload) {
    let factoryPromise;
    const factory = environment => {
      if (!factoryPromise) {
        factoryPromise = readClassicAsset(path, '_swoofMovieFactory', 'embedded SWF').then(factory => {
          if (typeof factory !== 'function') throw new Error('Missing compiled embedded SWF factory: ' + path);
          return factory;
        }).catch(error => { factoryPromise = null; throw error; });
      }
      return factoryPromise.then(factory => factory(environment, loadMovieAssets, getBinaryPayload));
    };
    if (length != null) return runtime.registerCompiledSwf(base64, length, version, factory);
    // Older bundles carry only the payload index and script path.
    const bytes = Uint8Array.from(global.atob(base64), byte => byte.charCodeAt(0));
    runtime.registerEmbeddedSwf(bytes, factory);
    return base64;
  }

  function resolveLinkedClass(name, getDefinition) {
    if (!name || typeof name !== 'string') return null;
    const definition = typeof getDefinition === 'function' && getDefinition(name);
    if (typeof definition === 'function') return definition;
    if (typeof global[name] === 'function') return global[name];
    const parts = name.split('.');
    let value = global;
    for (const part of parts) value = value == null ? undefined : value[part];
    if (typeof value === 'function') return value;
    const shortName = parts[parts.length - 1];
    return typeof global[shortName] === 'function' ? global[shortName] : null;
  }

  function mountMovie(movie, installScripts) {
    // Bundles with a movie-data.js pass null and the data arrives through the global.
    if (!movie) {
      movie = global.__swoofMovieData;
      if (!movie) throw new Error('Missing movie data (movie-data.js)');
      delete global.__swoofMovieData;
    }
    if (movie.player && runtime.playerId && movie.player !== runtime.playerId) {
      global.console?.warn?.('swoof: this movie was converted by a different swf2js build than the player (swoof.js) it loaded. '
        + 'Reconvert it, or convert it with --standalone to keep its own player.');
    }
    const { stageWidth, stageHeight, frameRate, background, assets, symbolClasses, exportAssets } = movie;
    const data = movie.timelineData;
    if (!data) throw new Error('Missing SWF timeline data');
    const { frameCount, scenes } = data;
    const anchorFrames = new Map();
    for (const [frameIndex, frame] of data.frames.entries()) {
      for (const name of frame?.namedAnchors || []) {
        if (!anchorFrames.has(name)) anchorFrames.set(name, frameIndex);
      }
    }
    function currentAnchorFrame() {
      const hash = window.location?.hash;
      if (!hash || hash.length < 2) return;
      try {
        return anchorFrames.get(decodeURIComponent(hash.slice(1)));
      } catch (_) {}
    }
    function publishRootAnchor(frameIndex) {
      const name = data.frames[frameIndex]?.namedAnchors?.[0];
      if (!name || currentAnchorFrame() === frameIndex) return;
      try {
        // A looping timeline updates the bookmark without growing browser history.
        window.history?.replaceState(window.history.state, '', '#' + encodeURIComponent(name));
      } catch (_) {}
    }
    const binaryPayloads = movie.binaryPayloads ?? global.__swoofBinaryData;
    if (!binaryPayloads) throw new Error('Missing SWF linked binary data');
    if (movie.binaryPayloads == null) delete global.__swoofBinaryData;
    const compiledPayloads = new Map();
    const getBinaryPayload = index => compiledPayloads.get(index) ?? binaryPayloads[index];
    for (const [index, path, length, version, url] of movie.embeddedMovies) {
      if (!url && compiledPayloads.has(index)) continue;
      const entry = registerEmbeddedMovie(binaryPayloads[index], path, length, version, getBinaryPayload);
      if (index !== null && !compiledPayloads.has(index)) compiledPayloads.set(index, entry);
      if (url) runtime.registerCompanionSwf(url, entry);
    }
    if (movie.linkedBinaryData.length) {
      runtime.setLinkedBinaryData(movie.linkedBinaryData.map(([name, index]) => [name, getBinaryPayload(index)]));
    }

    const loaded = Object.create(null);
    const canvas = document.getElementById('stage');
    const ctx = canvas ? canvas.getContext('2d') : null;
    const stage = runtime.stage;
    stage.stageWidth = stageWidth;
    stage.stageHeight = stageHeight;
    stage.frameRate = frameRate;
    stage.loaderInfo._configureRootLoad({
      width: stageWidth, height: stageHeight, frameRate,
      swfVersion: movie.swfVersion, bytesTotal: movie.swfBytesTotal,
    });

    let host, lookupClass, constructingDocumentClass;
    function bindConstructingDocument(instance) {
      // Use instanceof so Proxy-wrapped constructors (MovieClip cast export) still match.
      if (!constructingDocumentClass || !instance || !(instance instanceof constructingDocumentClass)) return false;
      instance.root = instance;
      instance.stage = stage;
      instance.loaderInfo = stage.loaderInfo;
      instance.loaderInfo.content = instance;
      return true;
    }

    installScripts((bridge, buttonActions) => {
      lookupClass = name => resolveLinkedClass(name, bridge.getDefinition);
      const bindings = runtime.createTimelineEngine(data, movie, Object.assign(bridge, {
        global, window, document, runtime, loaded, ctx, bindConstructingDocument,
        resolveLinkedClass: lookupClass,
        onRootFrameEntered: anchorFrames.size ? publishRootAnchor : undefined,
        requestAnimationFrame: callback => global.requestAnimationFrame(callback),
      }), buttonActions);
      const { timeline, displayList, FRAMES, CHARACTERS, normalizeSceneGotoArguments } = bindings;
      function goTo(play, frame, scene, sceneBias) {
        const args = normalizeSceneGotoArguments(frame, scene, sceneBias, scenes);
        if (args.scene == null && args.sceneBias == null) args.scene = host.root.currentScene?.name;
        const method = play ? 'gotoAndPlay' : 'gotoAndStop';
        timeline[method](args.frame, args.scene, args.sceneBias);
      }
      const root = {
        name: 'root', x: 0, y: 0, scaleX: 100, scaleY: 100,
        width: stageWidth, height: stageHeight, alpha: 100, visible: true, rotation: 0,
        currentFrame: 1, totalFrames: frameCount, parent: null,
        _swoofSourceBytes: stage.loaderInfo.bytesTotal,
        gotoAndPlay: (frame, scene, bias) => goTo(true, frame, scene, bias),
        gotoAndStop: (frame, scene, bias) => goTo(false, frame, scene, bias),
        nextFrame: () => timeline.nextFrame(),
        prevFrame: () => timeline.prevFrame(),
        nextScene: () => timeline.nextScene(),
        prevScene: () => timeline.prevScene(),
        play: () => timeline.play(),
        stop: () => timeline.stop(),
      };
      host = window.__swoof = {
        stageWidth, stageHeight, frameRate, frameCount, background, assets, loaded, exportAssets,
        fontLookup: runtime.createMovieFontLookup(assets, loaded),
        timeline, displayList, characters: CHARACTERS, frames: FRAMES, root, symbolClasses,
        playSound: (id, loops) => runtime.playSound(id, loops),
      };
      return Object.assign(bindings, {
        root, loaded, ctx, canvas, bindConstructingDocument, resolveLinkedClass: lookupClass,
        ASSETS: assets, SYMBOL_CLASSES: symbolClasses, EXPORT_ASSETS: exportAssets,
        STAGE_WIDTH: stageWidth, STAGE_HEIGHT: stageHeight, FRAME_RATE: frameRate, BACKGROUND: background,
      });
    });

    function bootDocumentClass() {
      for (const symbol of symbolClasses) {
        if (symbol.id !== 0) continue;
        const Class = lookupClass(symbol.name);
        if (typeof Class !== 'function') {
          global.console?.warn('swoof: missing document class', symbol.name);
          continue;
        }
        try {
          constructingDocumentClass = Class;
          let main;
          try {
            main = new Class();
            bindConstructingDocument(main);
          } finally {
            constructingDocumentClass = null;
          }
          main.totalFrames = main.framesLoaded = frameCount;
          main.currentFrame = (host.timeline.frame | 0) + 1;
          main._swoofHostTimeline = true;
          host.main = main;
          if (main._playing === false) host.timeline.setPlayback(false);
          main.stage = null;
          global.stage = stage;
          stage.addChild(main);
          return;
        } catch (error) {
          global.console?.warn('swoof: document class', symbol.name, error?.message || error);
        }
      }
    }

    let bootStarted = false;
    function boot() {
      if (bootStarted) return;
      bootStarted = true;
      loadMovieAssets(assets, loaded).then(() => {
        stage.loaderInfo.bytesLoaded = stage.loaderInfo.bytesTotal;
        host.bitmapData = Object.create(null);
        for (const asset of assets) {
          const image = loaded[asset.id];
          if (asset.type !== 'bitmap' || !image) continue;
          const bitmap = new runtime.builtins.BitmapData(image.naturalWidth || asset.width || 0, image.naturalHeight || asset.height || 0, true);
          bitmap._img = image;
          host.bitmapData[asset.id] = bitmap;
        }
        if (anchorFrames.size) {
          const frameIndex = currentAnchorFrame();
          if (frameIndex != null) host.timeline.frame = frameIndex;
          window.addEventListener?.('hashchange', () => {
            const nextFrame = currentAnchorFrame();
            if (nextFrame != null && nextFrame !== host.timeline.frame) host.timeline.gotoAndPlay(nextFrame + 1);
          });
        }
        bootDocumentClass();
        host.timeline.enter();
        const main = host.main;
        if (main?.loaderInfo) main.loaderInfo._completeRootLoad(main);
        host.timeline.start();
      });
    }
    if (document.readyState === 'complete') boot();
    else window.addEventListener('load', boot);
    return host;
  }

  runtime.mountMovie = mountMovie;
}
