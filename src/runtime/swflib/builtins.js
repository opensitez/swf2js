  // Register on global for extends, `new ColorTransform`, and AVM2 `_findProp`
  var builtins = {
    ColorTransform: ColorTransform,
    Matrix: Matrix,
    Matrix3D: Matrix3D,
    Vector: Vector,
    Vector3D: Vector3D,
    Point: Point,
    Rectangle: Rectangle,
    Transform: Transform,
    Event: Event,
    EventDispatcher: EventDispatcher,
    IEventDispatcher: IEventDispatcher,
    TextEvent: TextEvent,
    MouseEvent: MouseEvent,
    TouchEvent: TouchEvent,
    TouchEventIntent: TouchEventIntent,
    GestureEvent: GestureEvent,
    GesturePhase: GesturePhase,
    PressAndTapGestureEvent: PressAndTapGestureEvent,
    TransformGestureEvent: TransformGestureEvent,
    KeyboardEvent: KeyboardEvent,
    FocusEvent: FocusEvent,
    IOErrorEvent: IOErrorEvent,
    ProgressEvent: ProgressEvent,
    HTTPStatusEvent: HTTPStatusEvent,
    StatusEvent: StatusEvent,
    AsyncErrorEvent: AsyncErrorEvent,
    TimerEvent: TimerEvent,
    SecurityErrorEvent: SecurityErrorEvent,
    Timer: Timer,
    StageScaleMode: StageScaleMode,
    StageAlign: StageAlign,
    StageQuality: StageQuality,
    TextFieldType: TextFieldType,
    TextFieldAutoSize: TextFieldAutoSize,
    AntiAliasType: AntiAliasType,
    GridFitType: GridFitType,
    BlendMode: BlendMode,
    DisplayObject: DisplayObject,
    InteractiveObject: InteractiveObject,
    DisplayObjectContainer: DisplayObjectContainer,
    Graphics: Graphics,
    GraphicsPathCommand: GraphicsPathCommand,
    GraphicsPathWinding: GraphicsPathWinding,
    Sprite: Sprite,
    Shape: Shape,
    MovieClip: MovieClip,
    FrameLabel: FrameLabel,
    SimpleButton: SimpleButton,
    BitmapData: BitmapData,
    BitmapDataChannel: BitmapDataChannel,
    Bitmap: Bitmap,
    TextField: TextField,
    TextFormat: TextFormat,
    StyleSheet: StyleSheet,
    TextLineMetrics: TextLineMetrics,
    Loader: Loader,
    LoaderInfo: LoaderInfo,
    Sound: Sound,
    SoundLoaderContext: SoundLoaderContext,
    SoundChannel: SoundChannel,
    SoundMixer: SoundMixer,
    SoundTransform: SoundTransform,
    ID3Info: ID3Info,
    BitmapFilter: BitmapFilter,
    ColorMatrixFilter: ColorMatrixFilter,
    ConvolutionFilter: ConvolutionFilter,
    DisplacementMapFilter: DisplacementMapFilter,
    DisplacementMapFilterMode: DisplacementMapFilterMode,
    BevelFilter: BevelFilter,
    GradientGlowFilter: GradientGlowFilter,
    GradientBevelFilter: GradientBevelFilter,
    BitmapFilterType: BitmapFilterType,
    BitmapFilterQuality: BitmapFilterQuality,
    BlurFilter: BlurFilter,
    DropShadowFilter: DropShadowFilter,
    GlowFilter: GlowFilter,
    Mouse: Mouse,
    MouseCursor: MouseCursor,
    MouseCursorData: MouseCursorData,
    Multitouch: Multitouch,
    MultitouchInputMode: MultitouchInputMode,
    Key: Key,
    Keyboard: Keyboard,
    Stage: StageClass,
    PerspectiveProjection: PerspectiveProjection,
    SharedObject: SharedObject,
    System: System,
    ApplicationDomain: ApplicationDomain,
    LoaderContext: LoaderContext,
    Security: Security,
    Capabilities: Capabilities,
    URLLoader: URLLoader,
    URLLoaderDataFormat: URLLoaderDataFormat,
    Socket: Socket,
    LocalConnection: LocalConnection,
    URLRequest: URLRequest,
    URLRequestHeader: URLRequestHeader,
    URLVariables: URLVariables,
    URLRequestMethod: URLRequestMethod,
    navigateToURL: navigateToURL,
    ExternalInterface: ExternalInterface,
    getTimer: getTimer,
    getQualifiedClassName: getQualifiedClassName,
    describeType: describeType,
    getDefinitionByName: getDefinitionByName,
    ByteArray: ByteArray,
    Endian: Endian,
    Dictionary: Dictionary,
    XML: XML,
    XMLList: XMLList,
    XMLDocument: XMLDocument,
    ContextMenuEvent: ContextMenuEvent,
    ContextMenu: ContextMenu,
    ContextMenuBuiltInItems: ContextMenuBuiltInItems,
    ContextMenuItem: ContextMenuItem,
    As2Color: As2Color,
    int: asInt,
    uint: asUint,
  };

  // ActionScript package root (games API paths like flash.geom.*) — not product branding
  var asPackages = {
    geom: {},
    events: {},
    display: {},
    media: {},
    filters: {},
    ui: {},
    system: {},
    utils: {},
    text: {},
    net: {},
    external: {},
    xml: {},
  };

  asPackages.geom.ColorTransform = ColorTransform;
  asPackages.geom.Matrix = Matrix;
  asPackages.geom.Matrix3D = Matrix3D;
  asPackages.geom.Point = Point;
  asPackages.geom.Rectangle = Rectangle;
  asPackages.geom.Transform = Transform;
  asPackages.geom.Vector3D = Vector3D;
  asPackages.Vector = Vector;
  try { global.Vector = Vector; } catch (_) {}
  asPackages.events.Event = Event;
  asPackages.events.EventDispatcher = EventDispatcher;
  asPackages.events.IEventDispatcher = IEventDispatcher;
  asPackages.events.TextEvent = TextEvent;
  asPackages.events.MouseEvent = MouseEvent;
  asPackages.events.TouchEvent = TouchEvent;
  asPackages.events.TouchEventIntent = TouchEventIntent;
  asPackages.events.GestureEvent = GestureEvent;
  asPackages.events.GesturePhase = GesturePhase;
  asPackages.events.PressAndTapGestureEvent = PressAndTapGestureEvent;
  asPackages.events.TransformGestureEvent = TransformGestureEvent;
  asPackages.events.KeyboardEvent = KeyboardEvent;
  asPackages.events.FocusEvent = FocusEvent;
  asPackages.events.ContextMenuEvent = ContextMenuEvent;
  asPackages.events.IOErrorEvent = IOErrorEvent;
  asPackages.events.ProgressEvent = ProgressEvent;
  asPackages.events.HTTPStatusEvent = HTTPStatusEvent;
  asPackages.events.StatusEvent = StatusEvent;
  asPackages.events.AsyncErrorEvent = AsyncErrorEvent;
  asPackages.events.TimerEvent = TimerEvent;
  asPackages.events.SecurityErrorEvent = SecurityErrorEvent;
  asPackages.utils.Timer = Timer;
  asPackages.display.StageScaleMode = StageScaleMode;
  asPackages.display.StageAlign = StageAlign;
  asPackages.display.StageQuality = StageQuality;
  asPackages.display.PerspectiveProjection = PerspectiveProjection;
  asPackages.display.BlendMode = BlendMode;
  asPackages.display.DisplayObject = DisplayObject;
  asPackages.display.InteractiveObject = InteractiveObject;
  asPackages.display.DisplayObjectContainer = DisplayObjectContainer;
  asPackages.display.Graphics = Graphics;
  asPackages.display.GraphicsPathCommand = GraphicsPathCommand;
  asPackages.display.GraphicsPathWinding = GraphicsPathWinding;
  asPackages.display.Sprite = Sprite;
  asPackages.display.Shape = Shape;
  asPackages.display.MovieClip = MovieClip;
  asPackages.display.FrameLabel = FrameLabel;
  asPackages.display.SimpleButton = SimpleButton;
  asPackages.display.BitmapData = BitmapData;
  asPackages.display.BitmapDataChannel = BitmapDataChannel;
  asPackages.display.Bitmap = Bitmap;
  asPackages.display.Stage = StageClass;
  asPackages.display.Loader = Loader;
  asPackages.display.LoaderInfo = LoaderInfo;
  asPackages.text.TextField = TextField;
  asPackages.text.TextFormat = TextFormat;
  asPackages.text.StyleSheet = StyleSheet;
  asPackages.text.TextLineMetrics = TextLineMetrics;
  asPackages.text.TextFieldType = TextFieldType;
  asPackages.text.TextFieldAutoSize = TextFieldAutoSize;
  asPackages.text.AntiAliasType = AntiAliasType;
  asPackages.text.GridFitType = GridFitType;
  asPackages.text.engine = textEngine;
  Object.assign(builtins, textEngine);
  asPackages.media.Sound = Sound;
  asPackages.media.SoundLoaderContext = SoundLoaderContext;
  asPackages.media.SoundChannel = SoundChannel;
  asPackages.media.SoundMixer = SoundMixer;
  asPackages.media.ID3Info = ID3Info;
  asPackages.media.SoundTransform = SoundTransform;
  asPackages.filters.BitmapFilter = BitmapFilter;
  asPackages.filters.ColorMatrixFilter = ColorMatrixFilter;
  asPackages.filters.ConvolutionFilter = ConvolutionFilter;
  asPackages.filters.DisplacementMapFilter = DisplacementMapFilter;
  asPackages.filters.DisplacementMapFilterMode = DisplacementMapFilterMode;
  asPackages.filters.BevelFilter = BevelFilter;
  asPackages.filters.GradientGlowFilter = GradientGlowFilter;
  asPackages.filters.GradientBevelFilter = GradientBevelFilter;
  asPackages.filters.BitmapFilterType = BitmapFilterType;
  asPackages.filters.BitmapFilterQuality = BitmapFilterQuality;
  asPackages.filters.BlurFilter = BlurFilter;
  asPackages.filters.DropShadowFilter = DropShadowFilter;
  asPackages.filters.GlowFilter = GlowFilter;
  asPackages.ui.Mouse = Mouse;
  asPackages.ui.MouseCursor = MouseCursor;
  asPackages.ui.MouseCursorData = MouseCursorData;
  asPackages.ui.Multitouch = Multitouch;
  asPackages.ui.MultitouchInputMode = MultitouchInputMode;
  asPackages.ui.Keyboard = Keyboard;
  asPackages.ui.ContextMenu = ContextMenu;
  asPackages.ui.ContextMenuBuiltInItems = ContextMenuBuiltInItems;
  asPackages.ui.ContextMenuItem = ContextMenuItem;
  asPackages.system.System = System;
  asPackages.system.ApplicationDomain = ApplicationDomain;
  asPackages.system.LoaderContext = LoaderContext;
  asPackages.system.Security = Security;
  asPackages.system.Capabilities = Capabilities;
  asPackages.system.SharedObject = SharedObject;
  asPackages.net.SharedObject = SharedObject;
  asPackages.net.URLLoader = URLLoader;
  asPackages.net.URLLoaderDataFormat = URLLoaderDataFormat;
  asPackages.net.Socket = Socket;
  asPackages.net.LocalConnection = LocalConnection;
  asPackages.net.URLRequest = URLRequest;
  asPackages.net.URLRequestHeader = URLRequestHeader;
  asPackages.net.URLVariables = URLVariables;
  asPackages.net.URLRequestMethod = URLRequestMethod;
  asPackages.net.navigateToURL = navigateToURL;
  asPackages.external.ExternalInterface = ExternalInterface;
  asPackages.utils.getTimer = getTimer;
  Object.assign(asPackages.utils, rootTimers.scheduling);
  asPackages.utils.getQualifiedClassName = getQualifiedClassName;
  asPackages.utils.describeType = describeType;
  asPackages.utils.getDefinitionByName = getDefinitionByName;
  asPackages.utils.ByteArray = ByteArray;
  asPackages.utils.Endian = Endian;
  asPackages.utils.Dictionary = Dictionary;
  asPackages.utils.Proxy = FlashProxy;
  asPackages.xml.XMLDocument = XMLDocument;

  var globalPackages = global.flash || (global.flash = {});
  Object.keys(asPackages).forEach(function (name) {
    var entry = asPackages[name];
    if (typeof entry === 'object') {
      Object.keys(entry).forEach(function (key) {
        var ctor = entry[key];
        if (typeof ctor === 'function' && /^[A-Z]/.test(key)) qualifiedBuiltinNames.set(ctor, 'flash.' + name + '::' + key);
      });
    }
    globalPackages[name] = typeof entry === 'object'
      ? Object.assign(globalPackages[name] || {}, entry)
      : entry;
  });

  for (var name in builtins) {
    if (Object.prototype.hasOwnProperty.call(builtins, name)) {
      try { global[name] = builtins[name]; } catch (_) {}
    }
  }
  try { global.navigateToURL = navigateToURL; } catch (_) {}
  try { global.ExternalInterface = ExternalInterface; } catch (_) {}
  try { global.int = asInt; } catch (_) {}
  try { global.uint = asUint; } catch (_) {}

  // Flash timeline motion uses a global enterFrameBeacon EventDispatcher
  var enterFrameBeacon = new EventDispatcher();
  try { global.enterFrameBeacon = enterFrameBeacon; } catch (_) {}

  // Event sounds use the owning movie's character IDs and media elements.
  // Embedded movies may have the same IDs as the root or each other.
  function createTimelineAudio(getMovie) {
    var activeTimelineSounds = Object.create(null);
    function pauseSound(audio) {
      try {
        if (audio.__swoofSoundChannel) audio.__swoofSoundChannel.stop();
        else { audio.pause(); audio.currentTime = 0; }
      } catch (_) {}
    }
    function stopTimelineSound(id) {
      var list = activeTimelineSounds[id] || [];
      delete activeTimelineSounds[id];
      for (var audio of list.slice()) audio.__swoofStopTimelineSound();
    }
    function stopAllTimelineSounds() {
      var ids = Object.keys(activeTimelineSounds);
      for (var i = 0; i < ids.length; i++) stopTimelineSound(ids[i]);
    }

    /** Play a loaded audio asset by character id (timeline StartSound / AS2). */
    function playTimelineSound(id, loops, soundInfo) {
      soundInfo = soundInfo || {};
      if (soundInfo.syncStop) { stopTimelineSound(id); return null; }
      var movie = getMovie();
      var loaded = movie && movie.loaded;
      if (!loaded || loaded[id] == null) return null;
      var active = activeTimelineSounds[id] || (activeTimelineSounds[id] = []);
      if (soundInfo.syncNoMultiple && active.length) return active[0];
      var src = loaded[id];
      try {
        var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src);
        rememberMixerMedia(a);
        var assets = movie.assets || [];
        var sampleRate = 44100;
        for (var mi = 0; mi < assets.length; mi++) if (assets[mi].id === (id | 0)) { sampleRate = assets[mi].sampleRate || sampleRate; break; }
        var startTime = soundInfo.inPoint == null ? 0 : soundInfo.inPoint / sampleRate;
        var endTime = soundInfo.outPoint == null ? (a.duration || Infinity) : soundInfo.outPoint / sampleRate;
        var repeats = Math.max(0, soundInfo.loopCount == null ? (loops | 0) - 1 : soundInfo.loopCount | 0);
        var envelope = Array.isArray(soundInfo.envelope) ? soundInfo.envelope.slice().sort(function (x, y) { return x.position - y.position; }) : [];
        a.loop = false;
        if (startTime) a.currentTime = startTime;
        var envelopeChannel = null, envelopeScheduled = false;
        if (envelope.length) {
          envelopeChannel = new SoundChannel();
          envelopeChannel._audio = a;
          envelopeChannel._applyTransform();
          a.__swoofSoundChannel = envelopeChannel;
        }
        function envelopeLevelsAt(position) {
          if (!envelope.length) return [32768, 32768];
          var next = 0;
          while (next < envelope.length && envelope[next].position < position) next++;
          var before = envelope[Math.max(0, next - 1)] || envelope[0];
          var after = envelope[Math.min(envelope.length - 1, next)] || before;
          if (position <= envelope[0].position) return [envelope[0].leftLevel, envelope[0].rightLevel];
          var span = after.position - before.position;
          var t = span > 0 ? Math.max(0, Math.min(1, (position - before.position) / span)) : 1;
          return [
            before.leftLevel + (after.leftLevel - before.leftLevel) * t,
            before.rightLevel + (after.rightLevel - before.rightLevel) * t,
          ];
        }
        function normalizedLevel(value) { return Math.max(0, Math.min(1, (+value || 0) / 32768)); }
        function applyEnvelope() {
          if (!envelope.length) return;
          var position = (a.currentTime || 0) * 44100;
          var levels = envelopeLevelsAt(position), left = normalizedLevel(levels[0]), right = normalizedLevel(levels[1]);
          if (envelopeChannel && envelopeChannel._routeGains) {
            var values = [left, 0, 0, right];
            for (var gi = 0; gi < 4; gi++) envelopeChannel._routeGains[gi].gain.value = values[gi];
            applyMixerVolume(a, 1);
          } else {
            applyMixerVolume(a, (left + right) / 2);
          }
        }
        function scheduleEnvelope() {
          envelopeScheduled = false;
          var gains = envelopeChannel && envelopeChannel._routeGains;
          var context = envelopeChannel && envelopeChannel._audioContext;
          if (!envelope.length || !gains || !context || typeof context.currentTime !== 'number' || !gains[0].gain.setValueAtTime || !gains[0].gain.linearRampToValueAtTime) {
            applyEnvelope();
            return;
          }
          var now = context.currentTime, samplePosition = (a.currentTime || 0) * 44100;
          var levels = envelopeLevelsAt(samplePosition);
          var initialValues = [normalizedLevel(levels[0]), 0, 0, normalizedLevel(levels[1])];
          for (var gi = 0; gi < 4; gi++) {
            var param = gains[gi].gain;
            try {
              param.cancelScheduledValues(now);
              param.setValueAtTime(initialValues[gi], now);
            } catch (_) { return applyEnvelope(); }
          }
          for (var ei = 0; ei < envelope.length; ei++) {
            var point = envelope[ei];
            if (point.position <= samplePosition) continue;
            var at = now + (point.position - samplePosition) / 44100;
            try {
              gains[0].gain.linearRampToValueAtTime(normalizedLevel(point.leftLevel), at);
              gains[3].gain.linearRampToValueAtTime(normalizedLevel(point.rightLevel), at);
            } catch (_) { return applyEnvelope(); }
          }
          envelopeScheduled = true;
          applyMixerVolume(a, 1);
        }
        function release() {
          var at = active.indexOf(a);
          if (at < 0) return;
          active.splice(at, 1);
          unregister();
          if (unroute) unroute();
          if (!active.length && activeTimelineSounds[id] === active) delete activeTimelineSounds[id];
          pauseSound(a);
        }
        function startPlayback() {
          try {
            var promise = a.play();
            if (promise && promise.catch) promise.catch(release);
            scheduleEnvelope();
          } catch (_) { release(); }
        }
        function finishOrRepeat() {
          if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
          if (repeats > 0) {
            repeats--;
            try { a.currentTime = startTime; } catch (_) { release(); return; }
            startPlayback();
          } else release();
        }
        a.addEventListener('timeupdate', function () {
          if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
          if (!envelopeScheduled) applyEnvelope();
          if (a.currentTime >= endTime) {
            try { a.pause(); } catch (_) {}
            finishOrRepeat();
          }
        });
        a.addEventListener('ended', finishOrRepeat);
        var unregister = registerMixerSound(release, function () { return a; }, function () {
          if (!envelope.length || envelopeScheduled) applyMixerVolume(a, 1);
          else applyEnvelope();
        });
        var unroute = envelopeChannel && envelopeChannel._sourceNode ? null : routeMixerMedia(a);
        a.__swoofStopTimelineSound = release;
        active.push(a);
        startPlayback();
        return a;
      } catch (_) {
        return null;
      }
    }

    return { playSound: playTimelineSound, stopSound: stopTimelineSound, stopAll: stopAllTimelineSounds };
  }

  var rootTimelineAudio = createTimelineAudio(function () { return global.__swoof; });

  global.__swoof_swflib = {
    version: 2,
    qualifiedAvm2BuiltinName: function (type) { return qualifiedBuiltinNames.get(type); },
    bitmapDataFromImage: bitmapDataFromImage,
    registerAvm1BitmapSource: function (clip, draw) { avm1BitmapSources.set(clip, draw); },
    builtins: builtins,
    packages: asPackages,
    setAvm2DefinitionLookup: function (lookup) { avm2DefinitionLookup = lookup; },
    setLinkedBinaryData: function (entries) { linkedBinaryData = new Map(entries); },
    registerEmbeddedSwf: registerEmbeddedSwf,
    registerCompanionSwf: registerCompanionSwf,
    createMovieFontLookup: createMovieFontLookup,
    createMovieTextBlock: createMovieTextBlock,
    createMovieTextField: createMovieTextField,
    flashDeviceFontAlias: flashDeviceFontAlias,
    applyCsmTextSettings: applyCsmTextSettings,
    bindTextFieldSize: bindTextFieldSize,
    bindAvm1TextFieldSize: bindTextFieldSize,
    bindAvm1TextFieldScroll: bindAvm1TextFieldScroll,
    bindAvm1TextFieldFormat: bindAvm1TextFieldFormat,
    broadcastAvm1TextField: broadcastAvm1TextField,
    commitAvm1TextFieldScroll: commitAvm1TextFieldScroll,
    Avm1LocalConnection: Avm1LocalConnection,
    createMovieLoader: createMovieLoader,
    registerCompiledSwf: registerCompiledSwf,
    stage: stageSingleton,
    registerIndexedAuthoredChildren: function (container, materialize) {
      if (container instanceof DisplayObjectContainer) indexedAuthoredChildren.set(container, materialize);
    },
    dispatchPendingStageRender: dispatchPendingStageRender,
    allowStageMouseFocusChange: allowStageMouseFocusChange,
    enterFrameBeacon: enterFrameBeacon,
    setCanvasHoverRouting: function (isAuthoredTarget) { canvasAuthoredTarget = isAuthoredTarget; },
    hasStagePrimaryDispatch: function (event) { return stagePrimaryDispatches.has(event); },
    primaryClickType: primaryClickType,
    cancelPrimaryClickSequence: function (target) {
      if (lastPrimaryClick?.button === target) lastPrimaryClick = null;
    },
    setCanvasTouchRouting: function (pick) { canvasAuthoredTouchPick = pick; },
    setCanvasTimelineOrder: function (compare) { canvasTimelineOrder = compare; },
    canvasPointerTargetAt: canvasProgrammaticPointerAt,
    canvasWheelTextAt: canvasWheelTextAt,
    timelineAuthoredAbove: timelineAuthoredAbove,
    mapsPointerToMouse: mapsPointerToMouse,
    normalizeFlashWheelDelta: normalizeFlashWheelDelta,
    openContextMenu: openContextMenu,
    pointerPassesDisplayMasks: pointerPassesDisplayMasks,
    pointerHitsLinkedChildArtwork: pointerHitsLinkedChildArtwork,
    pointerMaskContains: pointerMaskContains,
    isDisplayMask: function (node) { return displayMaskOwners.has(node); },
    assignedDisplayMask: function (node) { return displayMasks.get(node); },
    registerAuthoredMaskSource: function (node, source) { authoredMaskSources.set(node, source); },
    registerAuthoredSpriteSizing: registerAuthoredSpriteSizing,
    paintStageMask: paintStageMask,
    bitmapStencilHasPixel: bitmapStencilHasPixel,
    setCanvasHoveredButton: function (button, cursorTarget, legacyControl) {
      _hoveredButton = button;
      setMouseCursorTarget(cursorTarget === undefined ? button : cursorTarget, legacyControl);
    },
    focusCanvasPointerTarget: focusCanvasPointerTarget,
    setMovieClipButtonState: setMovieClipButtonState,
    renderDisplayTree: renderDisplayTree,
    renderTimelineStage: renderTimelineStage,
    authoredTextBounds: authoredTextBounds,
    authoredTextFormatNumber: authoredTextFormatNumber,
    paintAuthoredText: paintAuthoredText,
    commitAvm1CanvasTextViewport: commitAvm1CanvasTextViewport,
    scrollCanvasText: scrollCanvasText,
    htmlTextToPlainText: htmlTextToPlainText,
    applyDisplayEffects: applyDisplayEffects,
    rasterBounds: rasterBounds,
    paintOpaqueBackground: paintOpaqueBackground,
    canCacheEffectRaster: canCacheEffectRaster,
    effectRasterCache: effectRasterCache,
    hitTestTextLink: topmostTextLinkAt,
    activateTextLink: activateTextLink,
    dispatchOffstageFrameConstructed: function (target) {
      if (hasDirectFrameListener(target, Event.FRAME_CONSTRUCTED)) dispatchDirectFrameEvent(target, Event.FRAME_CONSTRUCTED);
    },
    /** Dispatch frame pulse for Animator* / enterFrameBeacon / stage listeners. */
    pulseFrameEvents: function () {
      var registered = Array.from(enterFrameReceivers);
      var notified = new Set();
      function enterFrame(node) {
        if (notified.has(node)) return;
        notified.add(node);
        dispatchDirectFrameEvent(node, Event.ENTER_FRAME);
      }
      function pulse(node) {
        if (!node || typeof node.dispatchEvent !== 'function') return;
        if (hasDirectFrameListener(node, Event.ENTER_FRAME)) enterFrame(node);
        try {
          node.dispatchEvent(new Event(Event.FRAME_CONSTRUCTED));
          node.dispatchEvent(new Event(Event.EXIT_FRAME));
        } catch (_) {}
        var kids = node._children;
        if (kids) {
          for (var i = 0; i < kids.length; i++) pulse(kids[i]);
        }
      }
      try {
        enterFrameBeacon.dispatchEvent(new Event(Event.ENTER_FRAME));
        enterFrameBeacon.dispatchEvent(new Event(Event.FRAME_CONSTRUCTED));
        enterFrameBeacon.dispatchEvent(new Event(Event.EXIT_FRAME));
      } catch (_) {}
      try { pulse(stageSingleton); } catch (_) {}
      for (var receiver of registered) {
        if (!enterFrameReceivers.has(receiver)) continue;
        var target = weakFrameReceivers ? receiver.deref() : receiver;
        if (!target) enterFrameReceivers.delete(receiver);
        else if (!hasDirectFrameListener(target, Event.ENTER_FRAME)) unregisterEnterFrameReceiver(target);
        else enterFrame(target);
      }
    },
    createTimelineAudio: createTimelineAudio,
    createMovieSoundScope: createMovieSoundScope,
    createMovieTimers: createMovieTimers,
    registerMixerSound: registerMixerSound,
    routeMixerMedia: routeMixerMedia,
    playSound: rootTimelineAudio.playSound,
    stopSound: rootTimelineAudio.stopSound,
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
