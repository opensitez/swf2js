/**
 * swoof swflib — shared SWF player API for browser bundles.
 *
 * Standalone file (no imports). Emitted next to bundle.js and loaded first:
 *   <script src="swflib.js"></script>
 *   <script src="bundle.js"></script>
 *
 * Provides geom / display / events / media / ui builtins games expect
 * (ColorTransform, MovieClip, Mouse, …). Game-specific timeline + AS live in bundle.js.
 *
 * The `flash.*` package object mirrors ActionScript package paths
 * (getDefinitionByName); it is not this library's product name.
 */
(function (global) {
  'use strict';

