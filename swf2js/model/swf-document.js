/**
 * @fileoverview Core SWF document model — shared typedefs used across all pipeline stages.
 */

/**
 * @typedef {Object} Rect
 * @property {number} xMin - in twips (1/20 px)
 * @property {number} xMax - in twips
 * @property {number} yMin - in twips
 * @property {number} yMax - in twips
 */

/**
 * @typedef {Object} Matrix
 * @property {number} a
 * @property {number} b
 * @property {number} c
 * @property {number} d
 * @property {number} tx
 * @property {number} ty
 */

/**
 * @typedef {Object} ColorTransform
 * @property {number} rMult
 * @property {number} gMult
 * @property {number} bMult
 * @property {number} aMult
 * @property {number} rAdd
 * @property {number} gAdd
 * @property {number} bAdd
 * @property {number} aAdd
 */

/**
 * @typedef {Object} SwfHeader
 * @property {"FWS"|"CWS"|"ZWS"} signature
 * @property {number} version
 * @property {number} fileLength
 * @property {Rect} frameSize
 * @property {number} frameRate - frames per second (8.8 fixed-point decoded)
 * @property {number} frameCount
 */

/**
 * @typedef {Object} RawTag
 * @property {number} code
 * @property {number} length
 * @property {Uint8Array} data
 * @property {number} offset - byte offset in decompressed body
 */

/**
 * @typedef {Object} SwfDocument
 * @property {SwfHeader} header
 * @property {RawTag[]} tags
 */

export {};
