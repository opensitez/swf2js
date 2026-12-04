/**
 * The library surface, declared once.
 * `swoof.geom.Matrix` is this object. Page globals are the same classes without
 * a package, for movies that look a name up unqualified.
 * Qualified names stay `flash.display::Sprite` because that is the string a
 * compiled movie passes to getDefinitionByName.
 */
import { ByteArray, Endian, FlashProxy } from './bytearray.js';
import { Dictionary } from './dictionary.js';
import { AntiAliasType, AsyncErrorEvent, BlendMode, ContextMenuEvent, DataEvent, Event, EventDispatcher, FocusEvent, GestureEvent, GesturePhase, GridFitType, HTTPStatusEvent, IEventDispatcher, IOErrorEvent, KeyboardEvent, MouseEvent, PressAndTapGestureEvent, ProgressEvent, SecurityErrorEvent, StageAlign, StageQuality, StageScaleMode, StatusEvent, TextEvent, TextFieldAutoSize, TextFieldType, Timer, TimerEvent, TouchEvent, TouchEventIntent, TransformGestureEvent, rootTimers } from './events.js';
import { ColorTransform, Matrix, Matrix3D, Point, Rectangle, Vector, Vector3D } from './geom.js';
import { DisplayObject, DisplayObjectContainer, InteractiveObject } from './display.js';
import { Graphics, GraphicsPathCommand, GraphicsPathWinding, Shape, Sprite } from './graphics.js';
import { Bitmap, BitmapData, BitmapDataChannel } from './bitmap.js';
import { As2Color, ContextMenu, ContextMenuBuiltInItems, ContextMenuItem } from './context-menu.js';
import { BevelFilter, BitmapFilter, BitmapFilterQuality, BitmapFilterType, BlurFilter, ColorMatrixFilter, ConvolutionFilter, DisplacementMapFilter, DisplacementMapFilterMode, DropShadowFilter, GlowFilter, GradientBevelFilter, GradientGlowFilter, MouseCursor, Multitouch, MultitouchInputMode } from './filters.js';
import { global } from './host.js';
import { FrameLabel, Loader, LoaderInfo, MovieClip, Scene, SimpleButton } from './loader.js';
import { PerspectiveProjection } from './projection.js';
import { ID3Info, Sound, SoundChannel, SoundLoaderContext, SoundMixer, SoundTransform } from './sound.js';
import { Key, Keyboard, Mouse, MouseCursorData, StageClass } from './stage.js';
import { ApplicationDomain, Capabilities, ExternalInterface, LoaderContext, LocalConnection, Security, SharedObject, Socket, XMLSocket, System, URLLoader, URLLoaderDataFormat, URLRequest, URLRequestHeader, URLRequestMethod, URLVariables, asInt, asUint, describeType, getDefinitionByName, getQualifiedClassName, getTimer, navigateToURL, qualifiedBuiltinNames } from './system.js';
import { TextField, TextLineMetrics } from './text-field.js';
import { Font, StyleSheet, TextFormat, TextFormatAlign, textEngine } from './text.js';
import { Transform } from './transform.js';
import { XML, XMLDocument, XMLList } from './xml.js';
import { XMLNode } from './xml-node.js';

export const asPackages = {};
export const builtins = {};

let packageTree;
export function flashPackageTree() {
  if (packageTree) return packageTree;
  packageTree = {
  geom: { ColorTransform, Matrix, Matrix3D, Point, Rectangle, Transform, Vector3D },
  events: {
    Event, EventDispatcher, IEventDispatcher, DataEvent, TextEvent, MouseEvent, TouchEvent, TouchEventIntent,
    GestureEvent, GesturePhase, PressAndTapGestureEvent, TransformGestureEvent, KeyboardEvent, FocusEvent,
    ContextMenuEvent, IOErrorEvent, ProgressEvent, HTTPStatusEvent, StatusEvent, AsyncErrorEvent,
    TimerEvent, SecurityErrorEvent,
  },
  display: {
    StageScaleMode, StageAlign, StageQuality, PerspectiveProjection, BlendMode,
    DisplayObject, InteractiveObject, DisplayObjectContainer, Graphics, GraphicsPathCommand, GraphicsPathWinding,
    Sprite, Shape, MovieClip, FrameLabel, Scene, SimpleButton, BitmapData, BitmapDataChannel, Bitmap,
    Stage: StageClass, Loader, LoaderInfo,
  },
  media: { Sound, SoundLoaderContext, SoundChannel, SoundMixer, ID3Info, SoundTransform },
  filters: {
    BitmapFilter, ColorMatrixFilter, ConvolutionFilter, DisplacementMapFilter, DisplacementMapFilterMode,
    BevelFilter, GradientGlowFilter, GradientBevelFilter, BitmapFilterType, BitmapFilterQuality,
    BlurFilter, DropShadowFilter, GlowFilter,
  },
  ui: {
    Mouse, MouseCursor, MouseCursorData, Multitouch, MultitouchInputMode, Keyboard,
    ContextMenu, ContextMenuBuiltInItems, ContextMenuItem,
  },
  system: { System, ApplicationDomain, LoaderContext, Security, Capabilities, SharedObject },
  utils: {
    Timer, getTimer, getQualifiedClassName, describeType, getDefinitionByName,
    ByteArray, Endian, Dictionary, Proxy: FlashProxy,
  },
  text: {
    TextField, TextFormat, TextFormatAlign, Font, StyleSheet, TextLineMetrics, TextFieldType, TextFieldAutoSize,
    AntiAliasType, GridFitType, engine: textEngine,
  },
  net: {
    SharedObject, URLLoader, URLLoaderDataFormat, Socket, XMLSocket, LocalConnection,
    URLRequest, URLRequestHeader, URLVariables, URLRequestMethod, navigateToURL,
  },
  external: { ExternalInterface },
  xml: { XMLDocument, XMLNode },
  Vector,
  };
  return packageTree;
}

export function hasSwoofBuiltin(rest, local) {
  if (rest === 'utils' && rootTimers.scheduling &&
      Object.prototype.hasOwnProperty.call(rootTimers.scheduling, local) &&
      rootTimers.scheduling[local] != null) return true;
  const tree = flashPackageTree();
  if (!rest) return local === 'Vector' && tree.Vector != null;
  let node = tree;
  for (const part of String(rest).split('.')) {
    if (node == null || (typeof node !== 'object' && typeof node !== 'function')) return false;
    node = node[part];
  }
  return node != null && Object.prototype.hasOwnProperty.call(node, local) && node[local] != null;
}

export function installFlash(names) {
  Object.assign(asPackages, flashPackageTree());

  for (const name in asPackages) {
    const entry = asPackages[name];
    if (typeof entry !== 'object' || !entry) {
      builtins[name] = entry;
      continue;
    }
    for (const key in entry) {
      if (key === 'Proxy' || key === 'engine') continue;
      builtins[key] = entry[key];
    }
    if (entry.engine) Object.assign(builtins, entry.engine);
  }
  Object.assign(builtins, { Key, As2Color, XML, XMLList, int: asInt, uint: asUint });
  Object.assign(asPackages.utils, rootTimers.scheduling);

  // One catalog. The page name `swoof` is this object. A movie runtime
  // inherits it and replaces only the classes that close over that movie.
  for (const name in asPackages) {
    const entry = asPackages[name];
    if (typeof entry !== 'object' || !entry) continue;
    for (const key in entry) {
      const value = entry[key];
      if (typeof value === 'function' && /^[A-Z]/.test(key)) {
        names.set(value, 'flash.' + name + '::' + key);
      }
    }
  }
  global.swoof = asPackages;
  for (const name in builtins) {
    try { global[name] = builtins[name]; } catch (_) {}
  }
}

export function qualifiedAvm2BuiltinName(type) {
  return qualifiedBuiltinNames.get(type);
}
