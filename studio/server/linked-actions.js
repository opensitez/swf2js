import { OP } from '../../swf2js/transpiler/avm1/avm1-opcodes.js';
import { reachableAvm1Actions } from '../../swf2js/transpiler/avm1/avm1-transpiler.js';

const jump = delta => [OP.Jump, 2, 0, delta & 255, (delta >> 8) & 255];
// An anonymous function definition skips its body using UI16, then leaves the
// unused function on the operand stack. Pop it before entering the next span.
const skipBody = size => [OP.DefineFunction, 5, 0, 0, 0, 0, size & 255, size >> 8];

/** Enter at the original handler while keeping backward branches into its adjacent record. */
export function standaloneLinkedActions(bytes, entry) {
  if (!entry) return bytes;
  if (entry <= 32767) {
    const output = new Uint8Array(5 + bytes.length);
    output.set(jump(entry));
    output.set(bytes, 5);
    return output;
  }
  // The swf2js linker fills the missing SWF record header with zeros just before
  // entry. Use its last byte for Pop, without displacing either side of a jump.
  if (entry <= 65536) {
    const output = new Uint8Array(8 + bytes.length);
    output.set(skipBody(entry - 1));
    output.set(bytes, 8);
    output[8 + entry - 1] = OP.Pop;
    return output;
  }

  // Several skips can cross a longer carrier. Each inserted island has a guard
  // Jump that ordinary handler execution takes, preserving its operand stack.
  const actions = reachableAvm1Actions(bytes, entry);
  const blocked = [];
  const branches = [];
  for (const { pc, op, nextPc, target, data } of actions) {
    let end = nextPc;
    // Leave embedded functions, try/with extents and record-count skips intact.
    if (op === OP.With || op === OP.WaitForFrame || op === OP.WaitForFrame2) end = Math.max(end, target ?? 0);
    if (end > pc + 1) blocked.push([pc + 1, end - 1]);
    if ((op === OP.Jump || op === OP.If) && data?.length >= 2) {
      const delta = ((data[0] | data[1] << 8) << 16) >> 16;
      const to = nextPc + delta;
      branches.push({ pc, nextPc, to });
      // A full-range branch has no room for an island between its ends.
      if (Math.abs(delta) > 32735) blocked.push([Math.min(nextPc, to), Math.max(nextPc, to) - 1]);
    }
  }
  const ranges = [];
  for (const [start, end] of blocked.sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  const cuts = [0];
  while (entry - cuts.at(-1) > 65530) {
    let cut = cuts.at(-1) + 65530;
    const range = ranges.find(([start, end]) => start <= cut && end >= cut);
    if (range) cut = range[0] - 1;
    if (cut <= cuts.at(-1)) throw new Error('Linked handler has no instruction boundary for a native entry');
    cuts.push(cut);
  }
  cuts.push(entry);
  const output = new Uint8Array(bytes.length + 8 + (cuts.length - 2) * 14 + 6);
  const boundaries = new Map();
  let cursor = 0;
  for (let i = 0; i < cuts.length; i++) {
    const start = cuts[i], end = cuts[i + 1];
    if (i > 0) {
      output.set(jump(end === undefined ? 1 : 9), cursor);
      cursor += 5;
      output[cursor++] = OP.Pop;
    }
    if (end !== undefined) {
      output.set(skipBody(end - start + 5), cursor);
      cursor += 8;
    }
    boundaries.set(start, cursor - start);
    const part = bytes.subarray(start, end);
    output.set(part, cursor);
    cursor += part.length;
  }
  const position = pc => {
    let i = cuts.length - 1;
    while (i > 0 && cuts[i] > pc) i--;
    return pc + boundaries.get(cuts[i]);
  };
  for (const { pc, nextPc, to } of branches) {
    const start = position(pc);
    const delta = position(to) - (start + nextPc - pc);
    if (delta < -32768 || delta > 32767) throw new Error('Linked handler branch exceeds the native AVM1 range after relocation');
    output[start + 3] = delta & 255;
    output[start + 4] = delta >> 8;
  }
  return output;
}
