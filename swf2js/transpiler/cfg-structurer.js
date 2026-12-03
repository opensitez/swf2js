/**
 * @fileoverview Structured control-flow reconstruction (CFG → if/else, while, do-while, switch).
 *
 * Shared by AVM1 and AVM2 transpilers. Takes a map/array of basic blocks with
 * statement lines and branch terminators and reconstructs clean ES2020 control flow,
 * falling back to a `switch (_pc)` dispatcher only for irreducible subgraphs.
 */

/**
 * @typedef {Object} BasicBlock
 * @property {number} id - Start byte offset (PC)
 * @property {string[]} stmts - Emitted JS statements inside this block
 * @property {"fallthrough"|"jump"|"branch"|"switch"|"return"|"throw"} term
 * @property {number|null} [next] - Target PC for fallthrough or jump
 * @property {string} [cond] - Condition JS expression for branch
 * @property {number|null} [trueTarget] - PC when cond is truthy
 * @property {number|null} [falseTarget] - PC when cond is falsy
 * @property {string} [switchExpr] - Switch discriminant expression
 * @property {number|null} [switchDefault] - Default target PC
 * @property {Array<{ values: number[], target: number }>} [switchCases]
 */

/**
 * Reconstruct structured ES2020 JS lines from a list of BasicBlocks (ordered by PC).
 * Block 0 (or `entryId`) is the entry point.
 *
 * @param {BasicBlock[]} blocks - Ordered by ascending `id`
 * @param {number} [entryId]
 * @param {string} [implicitExit] - Statement that leaves the bytecode region
 * @param {() => string[]} [emitDispatcher] - Fallback when branches cannot be emitted without dropping a transfer
 * @returns {string[]}
 */
export function structureCfg(blocks, entryId, implicitExit, emitDispatcher) {
  if (blocks.length === 0) return [];
  if (implicitExit) blocks = connectImplicitExits(blocks, implicitExit);

  const startId = entryId ?? blocks[0].id;
  /** @type {Map<number, BasicBlock>} */
  const blockMap = new Map();
  /** @type {Map<number, number>} */
  const orderIndex = new Map();
  for (let i = 0; i < blocks.length; i++) {
    blockMap.set(blocks[i].id, blocks[i]);
    orderIndex.set(blocks[i].id, i);
  }

  if (!blockMap.has(startId)) return [];

  // Compute successors & predecessors over reachable blocks
  const { reachable, preds, succs } = computeGraph(startId, blockMap);
  const rBlocks = blocks.filter(b => reachable.has(b.id));
  if (rBlocks.length === 0) return [];

  // For very large/complex CFGs, cap dominator cost; iterative doms on <=2000 blocks is ~1ms
  const doms = computeDominators(startId, rBlocks, preds);
  const naturalLoops = findNaturalLoops(rBlocks, succs, preds, doms, orderIndex);
  if (emitDispatcher) {
    // The structured loop emitter picks one follow block. With multiple exits
    // inside nested loops it can inline an exit in the wrong loop and re-run a latch.
    for (const [outerHeader, outer] of naturalLoops) {
      for (const [innerHeader, inner] of naturalLoops) {
        if (outer.body.has(innerHeader) && !inner.body.has(outerHeader) &&
            (outer.exits.size > 1 || inner.exits.size > 1)) return emitDispatcher();
      }
    }
  }
  const postDoms = computePostDominators(rBlocks, succs, preds, orderIndex);
  const fwdReach = computeForwardReachable(rBlocks, succs, orderIndex);

  const out = [];
  const emitted = new Set();
  const loopRegions = [];
  let nextJoinLabel = 0;
  let unresolvedTransfer = false;

  function emitRegion(id, stopId, loopHeader, loopExit, scopeVisited, depth) {
    if (loopHeader === null || stopId === null) {
      emitRegionBody(id, stopId, loopHeader, loopExit, scopeVisited, depth);
      return;
    }
    const region = { stopId, loopHeader, label: null };
    const start = out.length;
    loopRegions.push(region);
    emitRegionBody(id, stopId, loopHeader, loopExit, scopeVisited, depth);
    loopRegions.pop();
    if (region.label) {
      for (let index = start; index < out.length; index++) out[index] = '  ' + out[index];
      out.splice(start, 0, `${region.label}: {`);
      out.push('}');
    }
  }

  /**
   * Emit structured code starting at `id`, stopping before `stopId` (merge point).
   * @param {number|null|undefined} id
   * @param {number|null} stopId
   * @param {number|null} loopHeader
   * @param {number|null} loopExit
   * @param {Set<number>} scopeVisited
   * @param {number} depth
   */
  function emitRegionBody(id, stopId, loopHeader, loopExit, scopeVisited, depth) {
    let cur = id;
    while (cur !== null && cur !== undefined && cur !== stopId) {
      if (depth > 80) {
        emitFallbackDispatcher(cur, stopId, loopHeader, loopExit);
        return;
      }

      // Handle loop control transfers when jumping to enclosing loop boundaries
      if (loopExit !== null && cur === loopExit) {
        out.push('break;');
        return;
      }
      if (loopHeader !== null && cur === loopHeader && scopeVisited.has(cur)) {
        out.push('continue;');
        return;
      }

      // An inner arm can skip its join and go straight to an enclosing join,
      // such as the increment shared by hits and misses in a collision loop.
      const join = loopHeader === null ? null
        : loopRegions.find(region => region.loopHeader === loopHeader && region.stopId === cur);
      if (join) {
        join.label ??= `_cfgJoin${nextJoinLabel++}`;
        out.push(`break ${join.label};`);
        return;
      }

      if (scopeVisited.has(cur) || emitted.has(cur)) {
        const shared = blockMap.get(cur);
        if (shared && (shared.term === 'return' || shared.term === 'throw') && shared.stmts.length <= 4) {
          for (const s of shared.stmts) out.push(s);
          return;
        }
        // A transfer to code already placed in a different arm requires the original graph.
        unresolvedTransfer = true;
        return;
      }

      const block = blockMap.get(cur);
      if (!block) return;

      // Check if `cur` is a natural loop header (not already the active loopHeader)
      const loop = naturalLoops.get(cur);
      if (loop && cur !== loopHeader) {
        scopeVisited.add(cur);
        const nextAfterLoop = emitLoop(cur, loop, stopId, scopeVisited, depth);
        cur = nextAfterLoop;
        continue;
      }

      scopeVisited.add(cur);
      emitted.add(cur);

      // Emit block's non-terminator statements
      for (const s of block.stmts) {
        out.push(s);
      }

      if (block.term === 'return' || block.term === 'throw') {
        return;
      }

      if (block.term === 'fallthrough' || block.term === 'jump') {
        cur = block.next ?? null;
        continue;
      }

      if (block.term === 'branch') {
        const tId = block.trueTarget ?? null;
        const fId = block.falseTarget ?? null;
        const cond = block.cond || 'true';

        // Direct loop-control shortcuts when inside a loop
        if (loopExit !== null && tId === loopExit && fId !== loopExit) {
          out.push(`if (${cond}) break;`);
          cur = fId;
          continue;
        }
        if (loopExit !== null && fId === loopExit && tId !== loopExit) {
          out.push(`if (${negateExpr(cond)}) break;`);
          cur = tId;
          continue;
        }
        if (loopHeader !== null && tId === loopHeader && fId !== loopHeader) {
          out.push(`if (${cond}) continue;`);
          cur = fId;
          continue;
        }
        if (loopHeader !== null && fId === loopHeader && tId !== loopHeader) {
          out.push(`if (${negateExpr(cond)}) continue;`);
          cur = tId;
          continue;
        }

        // A missing successor ends this activation. It is a possible exit,
        // so the other successor cannot be a post-dominator of this branch.
        if (tId === null || fId === null) {
          if (tId === fId) {
            out.push(`if (${cond}) return;`);
            out.push('return;');
            return;
          }
          out.push(`if (${tId === null ? cond : negateExpr(cond)}) return;`);
          cur = tId === null ? fId : tId;
          continue;
        }

        if (tId === fId) {
          out.push(`void (${cond});`);
          cur = tId;
          continue;
        }

        // Find merge point (immediate post-dominator or earliest common forward node, bounded by stopId)
        const mergeId = findBranchMerge(cur, tId, fId, stopId, loopHeader);

        // Pattern: if (cond) { then } -> merge
        if (fId === mergeId && tId !== null) {
          out.push(`if (${cond}) {`);
          emitIndented(tId, mergeId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
          out.push(`}`);
          cur = mergeId;
          continue;
        }

        // Pattern: if (!(cond)) { else } -> merge
        if (tId === mergeId && fId !== null) {
          out.push(`if (${negateExpr(cond)}) {`);
          emitIndented(fId, mergeId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
          out.push(`}`);
          cur = mergeId;
          continue;
        }

        // Pattern: early return/throw on true branch -> no `else` wrapper needed
        const tBlock = tId !== null ? blockMap.get(tId) : null;
        if (tBlock && (tBlock.term === 'return' || tBlock.term === 'throw') && mergeId === null) {
          out.push(`if (${cond}) {`);
          emitIndented(tId, stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
          out.push(`}`);
          cur = fId;
          continue;
        }

        // Pattern: early return/throw on false branch
        const fBlock = fId !== null ? blockMap.get(fId) : null;
        if (fBlock && (fBlock.term === 'return' || fBlock.term === 'throw') && mergeId === null) {
          out.push(`if (${negateExpr(cond)}) {`);
          emitIndented(fId, stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
          out.push(`}`);
          cur = tId;
          continue;
        }

        // Full if / else
        out.push(`if (${cond}) {`);
        if (tId !== null) {
          emitIndented(tId, mergeId ?? stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
        }
        out.push(`} else {`);
        if (fId !== null) {
          emitIndented(fId, mergeId ?? stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
        }
        out.push(`}`);
        cur = mergeId;
        continue;
      }

      if (block.term === 'switch') {
        const cases = block.switchCases ?? [];
        const defId = block.switchDefault ?? null;
        const mergeId = findSwitchMerge(cur, cases, defId, stopId, postDoms, orderIndex);
        const beforeSwitch = new Set(emitted);
        const armBlocks = new Set();
        const emitArm = target => {
          // One dispatch may run through another arm's entry before reaching
          // the common continuation. Each arm needs its own copy of that code.
          out.push('  {');
          const bodyStart = out.length;
          emitRegion(target, mergeId ?? stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
          for (let k = bodyStart; k < out.length; k++) out[k] = '    ' + out[k];
          const term = blockMap.get(target)?.term;
          if (term !== 'return' && term !== 'throw') out.push('    break;');
          out.push('  }');
          for (const id of emitted) {
            if (beforeSwitch.has(id)) continue;
            armBlocks.add(id);
            emitted.delete(id);
          }
        };

        out.push(`switch (${block.switchExpr ?? '0'}) {`);
        for (const c of cases) {
          for (const v of c.values) {
            out.push(`  case ${v}:`);
          }
          emitArm(c.target);
        }
        if (defId !== null && defId !== mergeId) {
          out.push(`  default:`);
          emitArm(defId);
        }
        out.push(`}`);
        for (const id of armBlocks) emitted.add(id);
        cur = mergeId;
        continue;
      }

      break;
    }
  }

  function emitIndented(id, stopId, loopHeader, loopExit, scopeVisited, depth) {
    const startIdx = out.length;
    emitRegion(id, stopId, loopHeader, loopExit, scopeVisited, depth);
    for (let k = startIdx; k < out.length; k++) {
      out[k] = '  ' + out[k];
    }
  }

  function findBranchMerge(id, trueTarget, falseTarget, stopId, loopHeader) {
    const merge = findMergeNode(id, trueTarget, falseTarget, stopId, postDoms, fwdReach, blockMap, orderIndex, loopHeader);
    const loop = naturalLoops.get(loopHeader);
    if (merge !== stopId) return merge;

    // A lookupswitch can dispatch to case bodies earlier in the bytecode.
    // The forward graph misses such paths to a shared tail. Only hoist a
    // direct branch target when every path through the other arm reaches it.
    const stopOrder = stopId === loopHeader ? Infinity : orderIndex.get(stopId) ?? Infinity;
    for (const [target, alternate] of [[trueTarget, falseTarget], [falseTarget, trueTarget]]) {
      const targetOrder = orderIndex.get(target);
      if ((loop && !loop.body.has(target)) || target === loopHeader ||
          targetOrder <= orderIndex.get(id) || targetOrder > stopOrder) continue;
      const path = new Set();
      const confirmed = new Set([target]);
      const reachesTarget = blockId => {
        if (confirmed.has(blockId)) return true;
        if (blockId === stopId || blockId === loopHeader || (loop && !loop.body.has(blockId)) ||
            path.has(blockId) || path.size > 80) return false;
        const block = blockMap.get(blockId);
        const edges = succs.get(blockId);
        if (!edges?.length || (block.term === 'branch' &&
            (!blockMap.has(block.trueTarget) || !blockMap.has(block.falseTarget))) ||
            (block.term === 'switch' && !blockMap.has(block.switchDefault))) return false;
        path.add(blockId);
        if (!edges.every(reachesTarget)) return false;
        path.delete(blockId);
        confirmed.add(blockId);
        return true;
      };
      if (reachesTarget(alternate)) return target;
    }
    return merge;
  }

  /**
   * Emit a natural loop headed at `headerId`.
   * Recognizes while, mxmlc-style jump-to-test while, do-while, and while(true).
   * Returns the follow/exit block ID after the loop.
   */
  function emitLoop(headerId, loop, outerStopId, scopeVisited, depth) {
    const header = blockMap.get(headerId);
    const { body, exits, backSources } = loop;

    // Choose primary exit node (first exit outside loop, ideally matching outerStopId or lowest PC)
    let exitId = null;
    if (exits.size > 0) {
      const sortedExits = Array.from(exits).sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
      exitId = sortedExits[0];
    }
    if (exitId === null) exitId = outerStopId;

    // 1. Standard while-loop at header: `header` is a branch with one arm in loop and one arm = exit
    const headerContainsOnlyBudgetChecks = header.stmts.every((stmt) => /^_avm[12]CheckBudget\(\d*\);$/.test(stmt));
    if (header.term === 'branch' && headerContainsOnlyBudgetChecks) {
      const tIn = header.trueTarget !== null && body.has(header.trueTarget);
      const fIn = header.falseTarget !== null && body.has(header.falseTarget);
      if (tIn && !fIn) {
        emitted.add(headerId);
        if (header.stmts.length === 0) {
          out.push(`while (${header.cond}) {`);
        } else {
          out.push(`while (true) {`);
          for (const s of header.stmts) out.push('  ' + s);
          out.push(`  if (${negateExpr(header.cond)}) break;`);
        }
        emitIndented(header.trueTarget, headerId, headerId, header.falseTarget, new Set(scopeVisited), depth + 1);
        out.push(`}`);
        return header.falseTarget;
      }
      if (fIn && !tIn) {
        emitted.add(headerId);
        if (header.stmts.length === 0) {
          out.push(`while (${negateExpr(header.cond)}) {`);
        } else {
          out.push(`while (true) {`);
          for (const s of header.stmts) out.push('  ' + s);
          out.push(`  if (${header.cond}) break;`);
        }
        emitIndented(header.falseTarget, headerId, headerId, header.trueTarget, new Set(scopeVisited), depth + 1);
        out.push(`}`);
        return header.trueTarget;
      }
    }

    // 2. mxmlc / ASC style loop: `header` unconditionally jumps to test block `C` at bottom of loop,
    //    and `C` branches back to `headerNext` (or `bodyEntry`) and exits to `exitId`.
    if (header.term === 'jump' && header.stmts.length === 0 && header.next !== null && body.has(header.next)) {
      const testBlock = blockMap.get(header.next);
      if (testBlock && testBlock.term === 'branch') {
        const tIn = testBlock.trueTarget !== null && body.has(testBlock.trueTarget) && testBlock.trueTarget !== headerId;
        const fIn = testBlock.falseTarget !== null && body.has(testBlock.falseTarget) && testBlock.falseTarget !== headerId;
        if ((tIn && !fIn) || (fIn && !tIn)) {
          const bodyEntry = tIn ? testBlock.trueTarget : testBlock.falseTarget;
          const loopExitTarget = tIn ? testBlock.falseTarget : testBlock.trueTarget;
          const condExpr = tIn ? testBlock.cond : negateExpr(testBlock.cond);

          emitted.add(headerId);
          emitted.add(testBlock.id);
          if (testBlock.stmts.length === 0) {
            out.push(`while (${condExpr}) {`);
            emitIndented(bodyEntry, testBlock.id, header.next, loopExitTarget, new Set(scopeVisited), depth + 1);
            out.push(`}`);
          } else {
            out.push(`while (true) {`);
            for (const s of testBlock.stmts) out.push('  ' + s);
            out.push(`  if (${negateExpr(condExpr)}) break;`);
            emitIndented(bodyEntry, testBlock.id, header.next, loopExitTarget, new Set(scopeVisited), depth + 1);
            out.push(`}`);
          }
          return loopExitTarget;
        }
      }
    }

    // 3. do { ... } while (cond): single back-edge source `T` is a conditional branch to `headerId`
    if (backSources.length === 1) {
      const tailId = backSources[0];
      const tail = blockMap.get(tailId);
      if (tail && tail.term === 'branch' && tailId !== headerId) {
        if (tail.trueTarget === headerId && !body.has(tail.falseTarget)) {
          emitted.add(headerId);
          emitted.add(tailId);
          out.push(`do {`);
          for (const s of header.stmts) out.push('  ' + s);
          if (header.term === 'fallthrough' || header.term === 'jump') {
            emitIndented(header.next, tailId, headerId, tail.falseTarget, new Set(scopeVisited), depth + 1);
          } else if (header.term === 'branch') {
            // Re-emit header without loop-header guard by emitting its branch inside do-while
            emitHeaderBranchInsideLoop(header, tailId, headerId, tail.falseTarget, scopeVisited, depth + 1);
          }
          for (const s of tail.stmts) out.push('  ' + s);
          out.push(`} while (${tail.cond});`);
          return tail.falseTarget;
        }
        if (tail.falseTarget === headerId && !body.has(tail.trueTarget)) {
          emitted.add(headerId);
          emitted.add(tailId);
          out.push(`do {`);
          for (const s of header.stmts) out.push('  ' + s);
          if (header.term === 'fallthrough' || header.term === 'jump') {
            emitIndented(header.next, tailId, headerId, tail.trueTarget, new Set(scopeVisited), depth + 1);
          } else if (header.term === 'branch') {
            emitHeaderBranchInsideLoop(header, tailId, headerId, tail.trueTarget, scopeVisited, depth + 1);
          }
          for (const s of tail.stmts) out.push('  ' + s);
          out.push(`} while (${negateExpr(tail.cond)});`);
          return tail.trueTarget;
        }
      }
    }

    // 4. Generic while (true) loop
    emitted.add(headerId);
    out.push(`while (true) {`);
    for (const s of header.stmts) out.push('  ' + s);
    if (header.term === 'fallthrough' || header.term === 'jump') {
      if (header.next === headerId) {
        out.push(`  continue;`);
      } else {
        emitIndented(header.next, exitId, headerId, exitId, new Set(scopeVisited), depth + 1);
      }
    } else if (header.term === 'branch') {
      emitHeaderBranchInsideLoop(header, exitId, headerId, exitId, scopeVisited, depth + 1);
    } else if (header.term === 'return' || header.term === 'throw') {
      // returns/throws already inside header.stmts
    }
    out.push(`}`);
    return exitId;
  }

  function emitHeaderBranchInsideLoop(header, stopId, loopHeader, loopExit, scopeVisited, depth) {
    const tId = header.trueTarget;
    const fId = header.falseTarget;
    const cond = header.cond;
    if (tId === loopExit) {
      out.push(`  if (${cond}) break;`);
      emitIndented(fId, stopId, loopHeader, loopExit, new Set(scopeVisited), depth);
    } else if (fId === loopExit) {
      out.push(`  if (${negateExpr(cond)}) break;`);
      emitIndented(tId, stopId, loopHeader, loopExit, new Set(scopeVisited), depth);
    } else {
      const mergeId = findBranchMerge(header.id, tId, fId, stopId, loopHeader);
      out.push(`  if (${cond}) {`);
      const s1 = out.length;
      emitRegion(tId, mergeId ?? stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
      for (let k = s1; k < out.length; k++) out[k] = '    ' + out[k];
      if (fId !== mergeId) {
        out.push(`  } else {`);
        const s2 = out.length;
        emitRegion(fId, mergeId ?? stopId, loopHeader, loopExit, new Set(scopeVisited), depth + 1);
        for (let k = s2; k < out.length; k++) out[k] = '    ' + out[k];
      }
      out.push(`  }`);
      if (mergeId !== null && mergeId !== stopId) {
        emitIndented(mergeId, stopId, loopHeader, loopExit, new Set(scopeVisited), depth);
      }
    }
  }

  /** Fallback dispatcher when recursion depth or irreducible CFG prevents inline folding. */
  function emitFallbackDispatcher(startBlockId, stopId, loopHeader, loopExit) {
    const subBlocks = [];
    const seen = new Set();
    const q = [startBlockId];
    while (q.length > 0) {
      const bid = q.pop();
      if (bid === null || bid === undefined || bid === stopId || bid === loopExit || seen.has(bid) || emitted.has(bid)) continue;
      const b = blockMap.get(bid);
      if (!b) continue;
      seen.add(bid);
      emitted.add(bid);
      subBlocks.push(b);
      for (const s of succs.get(bid) ?? []) q.push(s);
    }
    if (subBlocks.length === 0) return;
    subBlocks.sort((a, b) => a.id - b.id);

    out.push(`var _pc = ${startBlockId};`);
    out.push(`_cfg: while (_pc !== -1) {`);
    out.push(`  switch (_pc) {`);
    for (const b of subBlocks) {
      out.push(`    case ${b.id}: {`);
      for (const s of b.stmts) out.push(`      ${s}`);
      if (b.term === 'return' || b.term === 'throw') {
        out.push(`      _pc = -1; break;`);
      } else if (b.term === 'fallthrough' || b.term === 'jump') {
        const nxt = b.next;
        if (nxt === null || nxt === stopId) out.push(`      _pc = -1; break;`);
        else if (nxt === loopExit) out.push(`      break _cfg;`);
        else out.push(`      _pc = ${nxt}; break;`);
      } else if (b.term === 'branch') {
        const t = b.trueTarget === null || b.trueTarget === stopId ? -1 : b.trueTarget;
        const f = b.falseTarget === null || b.falseTarget === stopId ? -1 : b.falseTarget;
        out.push(`      _pc = (${b.cond}) ? ${t} : ${f}; break;`);
      } else {
        out.push(`      _pc = -1; break;`);
      }
      out.push(`    }`);
    }
    out.push(`    default: _pc = -1; break;`);
    out.push(`  }`);
    out.push(`}`);
  }

  emitRegion(startId, null, null, null, new Set(), 0);
  return unresolvedTransfer && emitDispatcher ? emitDispatcher() : out;
}

// ---- Graph analysis helpers ----

function connectImplicitExits(blocks, statement) {
  // A terminal transfer must be a graph edge. Otherwise an exit reached by a
  // jump in a loop can look like an empty arm that falls through to its latch.
  const exitId = blocks[blocks.length - 1].id + 1;
  let used = false;
  const connected = blocks.map(block => {
    if ((block.term === 'jump' || block.term === 'fallthrough') && block.next == null) {
      used = true;
      return { ...block, next: exitId };
    }
    if (block.term === 'branch' && (block.trueTarget == null || block.falseTarget == null)) {
      used = true;
      return { ...block, trueTarget: block.trueTarget ?? exitId, falseTarget: block.falseTarget ?? exitId };
    }
    return block;
  });
  if (used) connected.push({ id: exitId, stmts: [statement], term: 'return' });
  return connected;
}

function computeGraph(startId, blockMap) {
  const reachable = new Set();
  const succs = new Map();
  const preds = new Map();
  const stack = [startId];

  while (stack.length > 0) {
    const id = stack.pop();
    if (reachable.has(id)) continue;
    const b = blockMap.get(id);
    if (!b) continue;
    reachable.add(id);

    const s = [];
    if ((b.term === 'fallthrough' || b.term === 'jump') && b.next != null && blockMap.has(b.next)) {
      s.push(b.next);
    } else if (b.term === 'branch') {
      if (b.trueTarget != null && blockMap.has(b.trueTarget)) s.push(b.trueTarget);
      if (b.falseTarget != null && blockMap.has(b.falseTarget) && b.falseTarget !== b.trueTarget) s.push(b.falseTarget);
    } else if (b.term === 'switch') {
      for (const c of b.switchCases ?? []) {
        if (blockMap.has(c.target) && !s.includes(c.target)) s.push(c.target);
      }
      if (b.switchDefault != null && blockMap.has(b.switchDefault) && !s.includes(b.switchDefault)) {
        s.push(b.switchDefault);
      }
    }
    succs.set(id, s);
    for (const target of s) {
      if (!preds.has(target)) preds.set(target, []);
      preds.get(target).push(id);
      if (!reachable.has(target)) stack.push(target);
    }
  }
  if (!preds.has(startId)) preds.set(startId, []);
  return { reachable, preds, succs };
}

function computeDominators(startId, rBlocks, preds) {
  // Bitwise/Set iterative dominator algorithm (Cooper-Harvey-Kennedy style using index sets)
  const doms = new Map();
  const allIds = new Set(rBlocks.map(b => b.id));
  doms.set(startId, new Set([startId]));
  for (const b of rBlocks) {
    if (b.id !== startId) doms.set(b.id, new Set(allIds));
  }

  let changed = true;
  let iters = 0;
  while (changed && iters++ < 100) {
    changed = false;
    for (const b of rBlocks) {
      if (b.id === startId) continue;
      const ps = (preds.get(b.id) ?? []).filter(p => doms.has(p));
      if (ps.length === 0) continue;
      const newDom = new Set(doms.get(ps[0]));
      for (let i = 1; i < ps.length; i++) {
        const pd = doms.get(ps[i]);
        for (const d of newDom) {
          if (!pd.has(d)) newDom.delete(d);
        }
      }
      newDom.add(b.id);
      const oldDom = doms.get(b.id);
      if (newDom.size !== oldDom.size) {
        doms.set(b.id, newDom);
        changed = true;
      }
    }
  }
  return doms;
}

function findNaturalLoops(rBlocks, succs, preds, doms, orderIndex) {
  /** @type {Map<number, { body: Set<number>, exits: Set<number>, backSources: number[] }>} */
  const loops = new Map();

  for (const u of rBlocks) {
    const uDoms = doms.get(u.id);
    if (!uDoms) continue;
    for (const h of succs.get(u.id) ?? []) {
      if (uDoms.has(h)) {
        // u -> h is a back-edge
        if (!loops.has(h)) {
          loops.set(h, { body: new Set([h]), exits: new Set(), backSources: [] });
        }
        const loop = loops.get(h);
        loop.backSources.push(u.id);
        const work = [u.id];
        while (work.length > 0) {
          const n = work.pop();
          if (!loop.body.has(n)) {
            loop.body.add(n);
            for (const p of preds.get(n) ?? []) {
              if (!loop.body.has(p)) work.push(p);
            }
          }
        }
      }
    }
  }

  for (const [, loop] of loops) {
    for (const n of loop.body) {
      for (const s of succs.get(n) ?? []) {
        if (!loop.body.has(s)) loop.exits.add(s);
      }
    }
  }
  return loops;
}

function computePostDominators(rBlocks, succs, preds, orderIndex) {
  // Compute post-dominators on forward edges (ignoring back-edges where target <= source)
  const postDoms = new Map();
  const exitNodes = rBlocks.filter(b => {
    const fwdSuccs = (succs.get(b.id) ?? []).filter(s => (orderIndex.get(s) ?? 0) > (orderIndex.get(b.id) ?? 0));
    return fwdSuccs.length === 0;
  });

  const allIds = new Set(rBlocks.map(b => b.id));
  for (const b of rBlocks) {
    postDoms.set(b.id, exitNodes.some(e => e.id === b.id) ? new Set([b.id]) : new Set(allIds));
  }

  let changed = true;
  let iters = 0;
  while (changed && iters++ < 100) {
    changed = false;
    for (let i = rBlocks.length - 1; i >= 0; i--) {
      const b = rBlocks[i];
      const fwdSuccs = (succs.get(b.id) ?? []).filter(s => (orderIndex.get(s) ?? 0) > (orderIndex.get(b.id) ?? 0));
      if (fwdSuccs.length === 0) continue;
      const newPd = new Set(postDoms.get(fwdSuccs[0]));
      for (let j = 1; j < fwdSuccs.length; j++) {
        const sd = postDoms.get(fwdSuccs[j]);
        for (const d of newPd) {
          if (!sd.has(d)) newPd.delete(d);
        }
      }
      newPd.add(b.id);
      const oldPd = postDoms.get(b.id);
      if (newPd.size !== oldPd.size) {
        postDoms.set(b.id, newPd);
        changed = true;
      }
    }
  }
  return postDoms;
}

function computeForwardReachable(rBlocks, succs, orderIndex) {
  const reach = new Map();
  for (let i = rBlocks.length - 1; i >= 0; i--) {
    const id = rBlocks[i].id;
    const ord = orderIndex.get(id) ?? 0;
    const set = new Set([id]);
    for (const s of succs.get(id) ?? []) {
      if ((orderIndex.get(s) ?? 0) > ord) {
        const sr = reach.get(s);
        if (sr) {
          for (const x of sr) set.add(x);
        } else {
          set.add(s);
        }
      }
    }
    reach.set(id, set);
  }
  return reach;
}

function findMergeNode(branchId, tId, fId, stopId, postDoms, fwdReach, blockMap, orderIndex, loopHeader = null) {
  const bOrd = orderIndex.get(branchId) ?? 0;
  const boundaryOrd = orderIndex.get(stopId) ?? Infinity;
  // A loop header behind the branch ends an iteration on a back edge.
  // Forward shared tails (including the latch) are still inside this region.
  const stopOrd = stopId === loopHeader && boundaryOrd <= bOrd ? Infinity : boundaryOrd;

  const pds = postDoms.get(branchId);
  if (pds) {
    const candidates = Array.from(pds)
      .filter(id => id !== branchId && (orderIndex.get(id) ?? 0) > bOrd)
      .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    if (candidates.length > 0) {
      const first = candidates[0];
      if ((orderIndex.get(first) ?? Infinity) <= stopOrd) return first;
      return stopId;
    }
  }

  // Fallback: earliest common forward-reachable node from both tId and fId
  if (tId !== null && fId !== null) {
    const tr = fwdReach.get(tId);
    const fr = fwdReach.get(fId);
    if (tr && fr) {
      let bestId = null;
      let bestOrd = Infinity;
      for (const id of tr) {
        if (!fr.has(id)) continue;
        const ord = orderIndex.get(id) ?? Infinity;
        if (ord > bOrd && ord <= stopOrd && ord < bestOrd) {
          bestOrd = ord;
          bestId = id;
        }
      }
      if (bestId !== null) return bestId;
    }
    const tb = blockMap.get(tId);
    const fb = blockMap.get(fId);
    if (tb && (tb.term === 'fallthrough' || tb.term === 'jump') && tb.next === fId) return fId;
    if (fb && (fb.term === 'fallthrough' || fb.term === 'jump') && fb.next === tId) return tId;
  }
  return stopId;
}

function findSwitchMerge(switchId, cases, defId, stopId, postDoms, orderIndex) {
  const targets = [defId, ...cases.map(entry => entry.target)];
  // AVM2 compilers can place the dispatch after its arms. The forward graph
  // drops those backward edges, but each arm still has its own post-dominators.
  const candidates = Array.from(postDoms.get(defId) ?? [])
    .filter(id => id !== switchId && (stopId === null || orderIndex.get(id) <= orderIndex.get(stopId)) &&
      targets.every(target => postDoms.get(target)?.has(id)))
    .sort((a, b) => orderIndex.get(a) - orderIndex.get(b));
  return candidates.length > 0 ? candidates[0] : stopId;
}

/** Simplify negation of a boolean condition expression without changing semantics. */
function negateExpr(expr) {
  let s = expr.trim();
  // Strip outer redundant parens
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0, wraps = true;
    for (let k = 0; k < s.length - 1; k++) {
      if (s[k] === '(') depth++;
      else if (s[k] === ')') depth--;
      if (depth === 0) { wraps = false; break; }
    }
    if (wraps) s = s.slice(1, -1).trim();
    else break;
  }
  if (s.startsWith('!')) {
    let inner = s.slice(1).trim();
    while (inner.startsWith('(') && inner.endsWith(')')) {
      let depth = 0, wraps = true;
      for (let k = 0; k < inner.length - 1; k++) {
        if (inner[k] === '(') depth++;
        else if (inner[k] === ')') depth--;
        if (depth === 0) { wraps = false; break; }
      }
      if (wraps) inner = inner.slice(1, -1).trim();
      else break;
    }
    return inner;
  }
  // Flip top-level equality comparisons safely
  const eqFlip = flipTopLevelOp(s);
  if (eqFlip) return eqFlip;
  return `!(${s})`;
}

function flipTopLevelOp(s) {
  let depth = 0, inStr = null, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
    if (depth === 0) {
      if (s.startsWith('===', i)) return `${s.slice(0, i)}!==${s.slice(i + 3)}`;
      if (s.startsWith('!==', i)) return `${s.slice(0, i)}===${s.slice(i + 3)}`;
      if (s.startsWith('==', i) && s[i + 2] !== '=') return `${s.slice(0, i)}!=${s.slice(i + 2)}`;
      if (s.startsWith('!=', i) && s[i + 2] !== '=') return `${s.slice(0, i)}==${s.slice(i + 2)}`;
    }
  }
  return null;
}
