// SPDX-License-Identifier: Apache-2.0
import { coreError } from '../core-error.ts';

function badDelta(reason: string, offset: number): Error {
  return coreError('invalid_pack', 'Invalid delta', { offset, reason });
}

/** Reads a delta header size: seven bits per byte, least significant first, top bit = more. */
function readSize(delta: Uint8Array, start: number): [number, number] {
  let size = 0;
  let shift = 0;
  let offset = start;
  for (;;) {
    const byte = delta[offset];
    if (byte === undefined) throw badDelta('the delta ends inside its header', offset);
    offset += 1;
    size += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if ((byte & 0x80) === 0) return [size, offset];
  }
}

/** The size of the object a delta produces, read from its header without applying it. */
export function deltaResultSize(delta: Uint8Array): number {
  const [, afterBase] = readSize(delta, 0);
  return readSize(delta, afterBase)[0];
}

/** One delta instruction: a copy of a byte range of the base, or an insert of literal bytes. */
type Instruction = { readonly from: 'base' | 'delta'; readonly offset: number; readonly size: number };

/**
 * Walks a delta's instructions from `start`, checking each against the base and the delta, and
 * calls `visit` with each one. Returns the number of bytes the instructions produce.
 */
function walkInstructions(
  base: Uint8Array,
  delta: Uint8Array,
  start: number,
  visit: (instruction: Instruction, written: number) => void,
): number {
  let written = 0;
  let offset = start;
  while (offset < delta.length) {
    const opcode = delta[offset] ?? 0;
    offset += 1;
    if ((opcode & 0x80) !== 0) {
      let copyOffset = 0;
      let copySize = 0;
      for (let bit = 0; bit < 4; bit += 1) {
        if ((opcode & (1 << bit)) !== 0) {
          copyOffset += (delta[offset] ?? 0) * 2 ** (8 * bit);
          offset += 1;
        }
      }
      for (let bit = 0; bit < 3; bit += 1) {
        if ((opcode & (0x10 << bit)) !== 0) {
          copySize += (delta[offset] ?? 0) * 2 ** (8 * bit);
          offset += 1;
        }
      }
      if (copySize === 0) copySize = 0x10000;
      if (offset > delta.length || copyOffset + copySize > base.length) {
        throw badDelta('a copy instruction runs past the base or the delta', offset);
      }
      visit({ from: 'base', offset: copyOffset, size: copySize }, written);
      written += copySize;
    } else if (opcode !== 0) {
      if (offset + opcode > delta.length) {
        throw badDelta('an insert instruction runs past the delta', offset);
      }
      visit({ from: 'delta', offset, size: opcode }, written);
      written += opcode;
      offset += opcode;
    } else {
      throw badDelta('reserved delta opcode 0', offset - 1);
    }
  }
  return written;
}

/**
 * Applies a git delta (the payload of an OFS_DELTA or REF_DELTA pack entry) to its base object:
 * the base size and result size, then copy instructions (byte ranges of the base) and insert
 * instructions (literal bytes). Throws an invalid_pack CoreError when the delta does not match
 * the base or its instructions run out of range. The instructions are measured before the result
 * is allocated, so a header claiming a result the instructions do not produce allocates nothing.
 */
export function applyDelta(base: Uint8Array, delta: Uint8Array): Uint8Array {
  const [baseSize, afterBase] = readSize(delta, 0);
  if (baseSize !== base.length) {
    throw badDelta(`the delta expects a ${baseSize}-byte base, the base has ${base.length}`, 0);
  }
  const [resultSize, start] = readSize(delta, afterBase);
  const produced = walkInstructions(base, delta, start, () => {});
  if (produced !== resultSize) {
    throw badDelta(`the delta produced ${produced} of ${resultSize} bytes`, delta.length);
  }
  const out = new Uint8Array(resultSize);
  walkInstructions(base, delta, start, ({ from, offset, size }, written) => {
    out.set((from === 'base' ? base : delta).subarray(offset, offset + size), written);
  });
  return out;
}
