/**
 * A QR code for a short text (the pairing link of remote access): byte mode, error
 * correction level M, versions 1 to 10 (up to 213 bytes). Written here so the link is
 * drawn without a package and without asking any service for an image.
 */

/** Per version (index 0 is version 1): error correction bytes per block, and the blocks' data sizes. */
const BLOCKS: ReadonlyArray<{ ec: number; data: readonly number[] }> = [
  { ec: 10, data: [16] },
  { ec: 16, data: [28] },
  { ec: 26, data: [44] },
  { ec: 18, data: [32, 32] },
  { ec: 24, data: [43, 43] },
  { ec: 16, data: [27, 27, 27, 27] },
  { ec: 18, data: [31, 31, 31, 31] },
  { ec: 22, data: [38, 38, 39, 39] },
  { ec: 22, data: [36, 36, 36, 37, 37] },
  { ec: 26, data: [43, 43, 43, 43, 44] },
];

const ALIGNMENT: ReadonlyArray<readonly number[]> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

/** Multiply in GF(2^8) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

/** The Reed-Solomon remainder of `data` for `degree` error correction bytes. */
function errorCorrection(data: readonly number[], degree: number): number[] {
  // The generator polynomial's coefficients, highest power first, without the leading 1.
  const generator = Array.from({ length: degree }, () => 0);
  generator[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      generator[j] = multiply(generator[j] ?? 0, root) ^ (generator[j + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  const remainder = Array.from({ length: degree }, () => 0);
  for (const byte of data) {
    const factor = byte ^ (remainder.shift() ?? 0);
    remainder.push(0);
    for (let i = 0; i < degree; i += 1) {
      remainder[i] = (remainder[i] ?? 0) ^ multiply(generator[i] ?? 0, factor);
    }
  }
  return remainder;
}

const MASKS: ReadonlyArray<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The codewords of a text: its bytes with their header, padded, in blocks with error correction, interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const spec = BLOCKS[version - 1];
  if (!spec) {
    throw new Error("The text is too long for a QR code.");
  }
  const capacity = spec.data.reduce((sum, size) => sum + size, 0);
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1) {
      bits.push((value >>> bit) & 1);
    }
  };
  append(0b0100, 4);
  append(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) {
    append(byte, 8);
  }
  append(0, Math.min(4, capacity * 8 - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0));
  }
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) {
    data.push(pad);
  }

  const blocks: number[][] = [];
  const corrections: number[][] = [];
  let offset = 0;
  for (const size of spec.data) {
    const block = data.slice(offset, offset + size);
    offset += size;
    blocks.push(block);
    corrections.push(errorCorrection(block, spec.ec));
  }
  const result: number[] = [];
  const longest = Math.max(...spec.data);
  for (let i = 0; i < longest; i += 1) {
    for (const block of blocks) {
      const value = block[i];
      if (value !== undefined) {
        result.push(value);
      }
    }
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (const correction of corrections) {
      result.push(correction[i] ?? 0);
    }
  }
  return result;
}

/** How many bytes of text a version holds. */
function byteCapacity(version: number): number {
  const spec = BLOCKS[version - 1];
  const capacity = spec ? spec.data.reduce((sum, size) => sum + size, 0) : 0;
  return capacity - (version < 10 ? 2 : 3);
}

/** How bad a pattern is to read, by the standard's four rules; lower is better. */
function penalty(modules: boolean[][]): number {
  const size = modules.length;
  const at = (x: number, y: number) => modules[y]?.[x] === true;
  let score = 0;
  for (let pass = 0; pass < 2; pass += 1) {
    const get = pass === 0 ? at : (x: number, y: number) => at(y, x);
    for (let y = 0; y < size; y += 1) {
      let run = 1;
      for (let x = 1; x < size; x += 1) {
        if (get(x, y) === get(x - 1, y)) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
        }
      }
      // A finder-like run of 1:1:3:1:1 with four light modules on one side.
      for (let x = 0; x + 10 < size; x += 1) {
        const cells = Array.from({ length: 11 }, (_, i) => get(x + i, y));
        const pattern = [true, false, true, true, true, false, true];
        const light = [false, false, false, false];
        const same = (start: number, expected: readonly boolean[]) =>
          expected.every((value, i) => cells[start + i] === value);
        if ((same(0, pattern) && same(7, light)) || (same(0, light) && same(4, pattern))) {
          score += 40;
        }
      }
    }
  }
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (at(x, y)) dark += 1;
      if (
        x + 1 < size &&
        y + 1 < size &&
        at(x, y) === at(x + 1, y) &&
        at(x, y) === at(x, y + 1) &&
        at(x, y) === at(x + 1, y + 1)
      ) {
        score += 3;
      }
    }
  }
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

/**
 * The modules of the QR code of `text`, row by row: true is dark. `mask` picks one of the
 * eight patterns instead of the one that reads best (for tests).
 */
export function qrModules(text: string, mask?: number): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (bytes.length > byteCapacity(version)) {
    version += 1;
    if (version > BLOCKS.length) {
      throw new Error("The text is too long for a QR code.");
    }
  }
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  /** Modules that are part of the code's frame, not of its data. */
  const fixed = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const set = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      (modules[y] as boolean[])[x] = dark;
      (fixed[y] as boolean[])[x] = true;
    }
  };

  // Timing patterns.
  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // Finder patterns with their separators.
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, distance !== 2 && distance !== 4);
      }
    }
  }
  // Alignment patterns, except where the finders are.
  const positions = ALIGNMENT[version - 1] ?? [];
  const last = positions.length - 1;
  positions.forEach((cy, row) => {
    positions.forEach((cx, column) => {
      const onFinder =
        (row === 0 && column === 0) ||
        (row === 0 && column === last) ||
        (row === last && column === 0);
      if (onFinder) {
        return;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });

  const drawFormat = (pattern: number) => {
    // Level M is 00; then the mask; then ten bits of error correction.
    const data = pattern;
    let remainder = data;
    for (let i = 0; i < 10; i += 1) {
      remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    }
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);

  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i += 1) {
      remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // The data, in the zigzag from the bottom right corner.
  const data = codewords(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < size; step += 1) {
      for (let side = 0; side < 2; side += 1) {
        const x = right - side;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - step : step;
        if (fixed[y]?.[x] === false && index < data.length * 8) {
          (modules[y] as boolean[])[x] =
            (((data[index >>> 3] ?? 0) >>> (7 - (index & 7))) & 1) === 1;
          index += 1;
        }
      }
    }
  }

  const applyMask = (pattern: number) => {
    const test = MASKS[pattern] as (x: number, y: number) => boolean;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (fixed[y]?.[x] === false && test(x, y)) {
          (modules[y] as boolean[])[x] = !modules[y]?.[x];
        }
      }
    }
  };

  let best = mask ?? 0;
  if (mask === undefined) {
    let lowest = Infinity;
    for (let pattern = 0; pattern < 8; pattern += 1) {
      applyMask(pattern);
      drawFormat(pattern);
      const score = penalty(modules);
      if (score < lowest) {
        lowest = score;
        best = pattern;
      }
      // Masking twice undoes it.
      applyMask(pattern);
    }
  }
  applyMask(best);
  drawFormat(best);
  return modules;
}

/** The code as the `d` of an SVG path, one unit per module, with a quiet zone of `margin`. */
export function qrPath(modules: readonly (readonly boolean[])[], margin = 4): string {
  const parts: string[] = [];
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) {
        parts.push(`M${x + margin},${y + margin}h1v1h-1z`);
      }
    });
  });
  return parts.join("");
}
