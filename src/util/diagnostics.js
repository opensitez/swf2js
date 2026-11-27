/**
 * @fileoverview Diagnostic collection — warnings and errors accumulate here throughout the pipeline.
 */

/** @import { Diagnostic } from '../model/transpile-result.js' */

export class DiagnosticsCollector {
  constructor() {
    /** @type {Diagnostic[]} */
    this._items = [];
  }

  /**
   * @param {string} message
   * @param {"parse"|"decode"|"transpile"|"emit"} stage
   * @param {Record<string, unknown>} [context]
   */
  warn(message, stage, context) {
    this._items.push({ level: 'warning', stage, message, context });
  }

  /**
   * @param {string} message
   * @param {"parse"|"decode"|"transpile"|"emit"} stage
   * @param {Record<string, unknown>} [context]
   */
  error(message, stage, context) {
    this._items.push({ level: 'error', stage, message, context });
  }

  /** @returns {Diagnostic[]} */
  all() {
    return this._items.slice();
  }

  /** @returns {boolean} */
  hasErrors() {
    return this._items.some(d => d.level === 'error');
  }

  /** @returns {Diagnostic[]} */
  errors() {
    return this._items.filter(d => d.level === 'error');
  }

  /** @returns {Diagnostic[]} */
  warnings() {
    return this._items.filter(d => d.level === 'warning');
  }
}
