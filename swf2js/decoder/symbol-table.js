/**
 * @fileoverview SymbolTable — maps SWF character IDs to decoded character structs.
 */

export class SymbolTable {
  constructor() {
    /** @type {Map<number, object>} */
    this._map = new Map();
  }

  /**
   * @param {number} id
   * @returns {object|undefined}
   */
  get(id) {
    return this._map.get(id);
  }

  /**
   * @param {number} id
   * @param {object} char
   */
  set(id, char) {
    this._map.set(id, char);
  }

  /** @returns {number[]} */
  ids() {
    return Array.from(this._map.keys());
  }

  /** @returns {boolean} */
  has(id) {
    return this._map.has(id);
  }
}
