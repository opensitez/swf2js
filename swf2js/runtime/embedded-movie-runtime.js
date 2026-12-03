/**
 * Set up a loaded movie around the generated, movie-specific lexical scope.
 * This function is serialized into swflib.js, so its dependencies are explicit.
 */
export function createEmbeddedMovieRuntime(hostRuntime, hostGlobal, environment, metadata, loadMovieAssets, getBinaryPayload, createMovie) {
  var domain = environment.applicationDomain;
  var childGlobal = Object.create(hostGlobal);
  var runtime = Object.create(hostRuntime);
  runtime.stage = null;
  runtime.pulseFrameEvents = function () {};
  runtime.setAvm2DefinitionLookup = function () {};
  var loaded = Object.create(null);
  var movieFonts = hostRuntime.createMovieFontLookup(metadata.assets, loaded);
  var MovieTextBlock = hostRuntime.createMovieTextBlock(movieFonts);
  var soundHost = { loaded: loaded, assets: metadata.assets, exportAssets: metadata.exportAssets };
  var scriptAudio = hostRuntime.createMovieSoundScope(function () { return soundHost; });
  var timelineAudio = hostRuntime.createTimelineAudio(function () { return childGlobal.__swoof; });
  var timers = hostRuntime.createMovieTimers();
  var MovieLoader = hostRuntime.createMovieLoader(environment.loaderInfo, domain);
  var activeTimeline = null;
  var stopped = false;
  function stopAudio() {
    if (stopped) return;
    stopped = true;
    scriptAudio.stopAll();
    timelineAudio.stopAll();
    if (activeTimeline) activeTimeline.setStreamPlaybackSuspended(true);
  }
  function stopMovie() {
    timers.stopAll();
    stopAudio();
  }
  if (environment.registerPendingStop) environment.registerPendingStop(stopMovie);
  runtime.playSound = function () {
    if (!stopped) return timelineAudio.playSound.apply(null, arguments);
  };
  runtime.stopSound = timelineAudio.stopSound;

  var HostDomain = hostRuntime.builtins.ApplicationDomain;
  function MovieDomain(parent) {
    return new HostDomain(arguments.length ? parent : domain);
  }
  MovieDomain.prototype = HostDomain.prototype;
  Object.setPrototypeOf(MovieDomain, HostDomain);
  MovieDomain.currentDomain = domain;
  MovieDomain.__swoofQualifiedName = 'flash.system.ApplicationDomain';

  function getMovieDefinition(name) {
    var qualified = String(name).replace('::', '.');
    if (qualified === 'flash.display.Loader' || qualified === 'Loader') return MovieLoader;
    if (qualified === 'flash.text.TextField' || qualified === 'TextField') return runtime.builtins.TextField;
    if (qualified === 'flash.text.engine.TextBlock' || qualified === 'TextBlock') return MovieTextBlock;
    if (qualified === 'flash.media.Sound') return scriptAudio.Sound;
    if (qualified === 'flash.utils.Timer') return timers.Timer;
    if (qualified.startsWith('flash.utils.')) {
      var operation = qualified.slice('flash.utils.'.length);
      if (Object.prototype.hasOwnProperty.call(timers.scheduling, operation)) return timers.scheduling[operation];
    }
    return domain.getDefinition(name);
  }
  runtime.builtins = Object.assign({}, hostRuntime.builtins, {
    ApplicationDomain: MovieDomain,
    getDefinitionByName: getMovieDefinition,
    Loader: MovieLoader,
    TextBlock: MovieTextBlock,
    Sound: scriptAudio.Sound,
    Timer: timers.Timer,
  }, timers.scheduling);
  runtime.packages = Object.assign({}, hostRuntime.packages, {
    system: Object.assign({}, hostRuntime.packages.system, { ApplicationDomain: MovieDomain }),
    display: Object.assign({}, hostRuntime.packages.display, { Loader: MovieLoader }),
    text: Object.assign({}, hostRuntime.packages.text, {
      engine: Object.assign({}, hostRuntime.packages.text.engine, { TextBlock: MovieTextBlock }),
    }),
    utils: Object.assign({}, hostRuntime.packages.utils, timers.scheduling,
      { getDefinitionByName: getMovieDefinition, Timer: timers.Timer }),
    media: Object.assign({}, hostRuntime.packages.media, { Sound: scriptAudio.Sound }),
  });
  childGlobal.ApplicationDomain = MovieDomain;
  childGlobal.Loader = MovieLoader;
  childGlobal.TextBlock = MovieTextBlock;
  childGlobal.Sound = scriptAudio.Sound;
  childGlobal.Timer = timers.Timer;
  Object.assign(childGlobal, timers.scheduling);
  childGlobal.flash = Object.assign({}, hostGlobal.flash, runtime.packages);
  // The movie script rebinds `globalThis` to childGlobal. Its rewritten
  // `globalThis.swoof.*` names must see this movie's Loader, Timer, Sound,
  // TextBlock, and ApplicationDomain, not the host copies inherited from the page.
  childGlobal.swoof = Object.assign({}, hostGlobal.swoof, runtime.packages);

  var canvas = hostGlobal.document.createElement('canvas');
  canvas.width = metadata.stageW;
  canvas.height = metadata.stageH;
  var ctx = canvas.getContext('2d');

  function bindTimeline(timeline, displayList, characters, frames, frameCount) {
    activeTimeline = timeline;
    var root = {
      name: 'root', x: 0, y: 0, scaleX: 100, scaleY: 100,
      width: metadata.stageW, height: metadata.stageH, alpha: 100, visible: true, rotation: 0,
      currentFrame: 1, totalFrames: frameCount, parent: null,
      _swoofSourceBytes: metadata.sourceBytes,
      gotoAndPlay: function (frame, scene, bias) { timeline.gotoAndPlay(frame, scene, bias); },
      gotoAndStop: function (frame, scene, bias) { timeline.gotoAndStop(frame, scene, bias); },
      nextFrame: function () { timeline.nextFrame(); },
      prevFrame: function () { timeline.prevFrame(); },
      play: function () { timeline.play(); },
      stop: function () { timeline.stop(); },
    };

    var host = childGlobal.__swoof = {
      stageWidth: metadata.stageW, stageHeight: metadata.stageH, frameRate: metadata.frameRate,
      frameCount: frameCount, timeline: timeline, displayList: displayList,
      characters: characters, frames: frames, root: root, loaded: loaded,
      fontLookup: movieFonts,
      bitmapData: Object.create(null), symbolClasses: metadata.symbolClasses,
    };
    var builtins = runtime.builtins;
    var MovieTextField = hostRuntime.createMovieTextField(characters);
    builtins.TextField = MovieTextField;
    runtime.packages.text.TextField = MovieTextField;
    childGlobal.TextField = MovieTextField;
    for (var asset of metadata.assets) {
      var image = loaded[asset.id];
      if (asset.type !== 'bitmap' || !image) continue;
      var bitmap = new builtins.BitmapData(image.naturalWidth || image.width, image.naturalHeight || image.height, true);
      bitmap._img = image;
      host.bitmapData[asset.id] = bitmap;
    }

    var constructingDocumentClass = null;
    function bindConstructingDocument(instance) {
      // Use instanceof so Proxy-wrapped constructors (MovieClip cast export) still match.
      if (!constructingDocumentClass || !(instance instanceof constructingDocumentClass)) return false;
      instance.root = instance;
      instance.loaderInfo = environment.loaderInfo;
      instance.stage = environment.loader && environment.loader.stage || null;
      instance._swoofTimeline = timeline;
      instance._swoofHostTimeline = true;
      instance.totalFrames = instance.framesLoaded = frameCount;
      host.main = instance;
      return true;
    }

    function boot(classes, resolveLinkedClass, runInitializers) {
      if (classes) {
        for (var name of Object.keys(classes)) {
          var value = classes[name];
          if (typeof value !== 'function' || !Object.prototype.hasOwnProperty.call(value, '__swoofQualifiedName')) continue;
          if (value.__swoofQualifiedName === name) domain._registerDefinition(name, value);
          Object.defineProperty(childGlobal, name, { value: value, writable: true, configurable: true });
        }
      }
      for (var entry of metadata.linkedBinaryData) {
        var binaryClass = resolveLinkedClass(entry[0]);
        if (typeof binaryClass === 'function') binaryClass.__swoofBinaryData = getBinaryPayload(entry[1]);
      }
      if (runInitializers) runInitializers();

      timeline.start = function () {};
      environment.loaderInfo.width = metadata.stageW;
      environment.loaderInfo.height = metadata.stageH;
      environment.loaderInfo.frameRate = metadata.frameRate;
      var documentClass = metadata.symbolClasses.find(function (symbol) { return symbol.id === 0; });
      var main;
      if (documentClass) {
        constructingDocumentClass = resolveLinkedClass(documentClass.name);
        if (typeof constructingDocumentClass !== 'function') {
          throw new Error('Missing embedded document class ' + documentClass.name);
        }
      } else constructingDocumentClass = builtins.MovieClip;
      try {
        main = new constructingDocumentClass();
        bindConstructingDocument(main);
      } finally {
        constructingDocumentClass = null;
      }

      if (main._playing === false) timeline.setPlayback(false);
      main._swoofTimelineCanvas = canvas;
      main._swoofStopTimelineAudio = stopAudio;
      main._swoofStopMovieTimers = timers.stopAll;
      var elapsed = 0;
      main.addEventListener(builtins.Event.ENTER_FRAME, function () {
        if (stopped || !hostRuntime.stage?.contains(main)) return;
        var parentRate = main.stage && main.stage.frameRate || metadata.frameRate;
        elapsed += metadata.frameRate / parentRate;
        var steps = Math.min(3, Math.floor(elapsed));
        elapsed %= 1;
        for (var i = 0; i < steps; i++) timeline.tick();
      });
      main.addEventListener(builtins.Event.ADDED_TO_STAGE, function () {
        if (!stopped) timeline.setStreamPlaybackSuspended(false);
      });
      main.addEventListener(builtins.Event.REMOVED_FROM_STAGE, function () {
        elapsed = 0;
        timeline.setStreamPlaybackSuspended(true);
      });
      timeline.enter();
      return main;
    }

    return { root: root, bindConstructingDocument: bindConstructingDocument, boot: boot };
  }

  return loadMovieAssets(metadata.assets, loaded).then(function () {
    if (stopped) return null;
    return createMovie({ global: childGlobal, runtime: runtime, loaded: loaded, ctx: ctx, bindTimeline: bindTimeline }, metadata);
  }).catch(function (error) {
    stopMovie();
    throw error;
  });
}
