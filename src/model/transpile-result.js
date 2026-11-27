/**
 * @fileoverview Transpiler output model — the result passed from Transpile stage to Emit stage.
 */

/**
 * @typedef {Object} Diagnostic
 * @property {"warning"|"error"} level
 * @property {"parse"|"decode"|"transpile"|"emit"} stage
 * @property {string} message
 * @property {Record<string, unknown>} [context]
 */

/**
 * @typedef {Object} AssetEntry
 * @property {number} id - SWF character ID
 * @property {"bitmap"|"audio"} type
 * @property {string} mimeType
 * @property {Uint8Array} data
 */

/**
 * @typedef {Object} TranspileResult
 * @property {string[]} jsFragments - ordered JS code blocks to concatenate into bundle.js
 * @property {AssetEntry[]} assets - binary assets (bitmaps, audio)
 * @property {Diagnostic[]} diagnostics
 * @property {string|null} backgroundColor - CSS hex color from SetBackgroundColor tag
 * @property {number} frameRate - frames per second
 * @property {Rect} stageSize - stage dimensions in twips
 * @property {boolean} usesWebGL - true when bitmap-heavy heuristic triggered
 */

export {};
