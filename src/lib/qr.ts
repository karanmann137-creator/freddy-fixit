// ─────────────────────────────────────────────────────────────────────────────
// src/lib/qr.ts — a QR encoder, by hand, because this repo has SIX runtime
// dependencies and a payment screen is not where the seventh gets added.
//
// WHY HAND-WRITTEN. The contractor is standing in someone's kitchen holding a
// phone. The client holds up their own phone, scans, and pays. That needs a QR
// code on screen, and every QR package on npm is 20-70KB of transitive install
// for one pure function. This file is pure arithmetic: no imports, no network,
// no DOM, no `window` at import time — so it works unchanged inside the native
// app the product is heading for.
//
// ⚠️ IT IS ALSO THE ONE KIND OF CODE IN THIS REPO YOU CANNOT EYEBALL. A QR with
// one wrong module does not look wrong; it looks exactly like a QR and simply
// does not scan, and the person who discovers that is a contractor at a door
// with a client waiting. So it was verified MECHANICALLY, not by reading:
// `tools/check_qr.py` regenerates the matrix for a spread of payloads with
// `segno` (a well-tested pure-Python encoder) and asserts every module matches,
// mask choice included. **Run it after any edit to this file.** segno is a
// sandbox-only check and is deliberately NOT a dependency of anything shipped.
//
// SCOPE, deliberately narrow — versions 1-6, byte mode, error correction M:
//   * Byte mode only. A URL is bytes; alphanumeric mode would encode our
//     lowercase path as bytes anyway.
//   * ECC level M (~15% recovery). L scans no better on a clean screen and
//     recovers less from a fingerprint or a glare streak; Q and H spend modules
//     on recovery we would rather spend on keeping the code small.
//   * Versions 1-6 cap the payload at 106 bytes. Our link is ~75
//     ("https://freddyfixit.ca/client-dashboard?job=" + a 36-char uuid), so v5
//     is what actually renders, with room to spare. Stopping at 6 removes the
//     version-information block entirely (it only exists from v7), which is a
//     whole class of placement bug that cannot occur here.
//   * At ECC M every version from 1 to 6 has EQUAL-SIZED blocks, so there is no
//     group-1/group-2 split to interleave. That is luck, not design — if this
//     ever grows past v6, the two-group case has to be written.
// `encodeQR` THROWS on a payload too long for v6. The caller renders a copy
// link instead; it must not render a QR it could not build.
// ─────────────────────────────────────────────────────────────────────────────

// ── GF(256), primitive polynomial 0x11d, generator 2 ────────────────────────
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const gmul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Reed-Solomon generator polynomial of degree `n`, coefficients high→low. */
function generatorPoly(n: number): number[] {
  let poly = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];                      // × x
      next[j + 1] ^= gmul(poly[j], EXP[i]);    // × α^i
    }
    poly = next;
  }
  return poly;
}

/** The `n` error-correction codewords for one data block. */
function rsRemainder(data: Uint8Array, n: number): Uint8Array {
  const g = generatorPoly(n);
  const buf = new Uint8Array(data.length + n);
  buf.set(data);
  for (let i = 0; i < data.length; i++) {
    const c = buf[i];
    if (!c) continue;
    // g[0] === 1, so this zeroes buf[i] and folds the rest forward.
    for (let j = 0; j < g.length; j++) buf[i + j] ^= gmul(g[j], c);
  }
  return buf.slice(data.length);
}

// ── Version table, ECC level M only ─────────────────────────────────────────
// [ total data codewords, blocks, ecc codewords per block ]
// Data per block = dataCodewords / blocks, and it divides exactly for 1-6.
const VERSIONS_M: ReadonlyArray<readonly [number, number, number]> = [
  [16, 1, 10],  // v1
  [28, 1, 16],  // v2
  [44, 1, 26],  // v3
  [64, 2, 18],  // v4
  [86, 2, 24],  // v5
  [108, 4, 16], // v6
];

/** Alignment-pattern centre coordinates per version (v1 has none). */
const ALIGN: ReadonlyArray<readonly number[]> = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
];

export const QR_MAX_BYTES = 106; // v6 at M, minus the 2-byte mode/length header

// ── Bit buffer ──────────────────────────────────────────────────────────────
class Bits {
  private bytes: number[] = [];
  private len = 0;
  push(value: number, width: number) {
    for (let i = width - 1; i >= 0; i--) {
      const bit = (value >>> i) & 1;
      if (this.len % 8 === 0) this.bytes.push(0);
      if (bit) this.bytes[this.bytes.length - 1] |= 0x80 >>> (this.len % 8);
      this.len++;
    }
  }
  get length() { return this.len; }
  toBytes() { return this.bytes.slice(); }
}

// ── Format information: 15 bits, BCH(15,5), masked with 0x5412 ─────────────
function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // ECC M is 0b00
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

// ── Masks ───────────────────────────────────────────────────────────────────
function maskAt(m: number, r: number, c: number): boolean {
  switch (m) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

/** The four standard penalty rules. Lowest total wins. */
function penalty(grid: Uint8Array, size: number): number {
  const at = (r: number, c: number) => grid[r * size + c];
  let score = 0;

  // Rule 1 — runs of five or more of the same colour, each direction.
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (at(r, c) === at(r, c - 1)) { run++; } else { if (run >= 5) score += run - 2; run = 1; }
    }
    if (run >= 5) score += run - 2;
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (at(r, c) === at(r - 1, c)) { run++; } else { if (run >= 5) score += run - 2; run = 1; }
    }
    if (run >= 5) score += run - 2;
  }

  // Rule 2 — every 2×2 block of one colour.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
    }
  }

  // Rule 3 — the 1:1:3:1:1 finder-lookalike with four light modules on either
  // side. Both orientations of the pattern count, in rows and in columns.
  const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (get: (i: number) => number, start: number, pat: number[]) => {
    for (let i = 0; i < pat.length; i++) if (get(start + i) !== pat[i]) return false;
    return true;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c + 11 <= size; c++) {
      const get = (i: number) => at(r, i);
      if (matches(get, c, P1)) score += 40;
      if (matches(get, c, P2)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r + 11 <= size; r++) {
      const get = (i: number) => at(i, c);
      if (matches(get, r, P1)) score += 40;
      if (matches(get, r, P2)) score += 40;
    }
  }

  // Rule 4 — deviation of the dark/light ratio from 50%.
  let dark = 0;
  for (let i = 0; i < grid.length; i++) dark += grid[i];
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

/**
 * Encode `text` as a QR matrix.
 *
 * Returns a square grid of 0/1 (1 = dark) and its side length in modules. The
 * caller is responsible for the quiet zone — four modules of background on every
 * side, which is part of the spec and not optional: a QR flush against the dark
 * edge of a card does not scan.
 *
 * @throws if the UTF-8 encoding of `text` exceeds QR_MAX_BYTES.
 */
export function encodeQR(text: string): { size: number; grid: Uint8Array; mask: number } {
  const data = new TextEncoder().encode(text);
  if (data.length > QR_MAX_BYTES) {
    throw new Error("QR payload too long: " + data.length + " bytes, max " + QR_MAX_BYTES);
  }

  // Smallest version that fits. The header is 4 mode bits + the character
  // count, which is 8 bits for byte mode below v10.
  let version = 0;
  for (let v = 1; v <= 6; v++) {
    if (data.length + 2 <= VERSIONS_M[v - 1][0]) { version = v; break; }
  }
  if (!version) throw new Error("QR payload too long for version 6");

  const [totalData, blocks, eccPerBlock] = VERSIONS_M[version - 1];
  const size = 17 + 4 * version;

  // ── Bitstream ─────────────────────────────────────────────────────────────
  const bits = new Bits();
  bits.push(0b0100, 4);          // byte mode
  bits.push(data.length, 8);     // character count
  for (const b of data) bits.push(b, 8);
  // Terminator: up to four zero bits, but never past capacity.
  const capacityBits = totalData * 8;
  bits.push(0, Math.min(4, capacityBits - bits.length));
  // Pad to a byte boundary, then alternate 0xEC / 0x11 to fill.
  if (bits.length % 8) bits.push(0, 8 - (bits.length % 8));
  const stream = bits.toBytes();
  for (let i = stream.length, alt = 0; i < totalData; i++, alt++) {
    stream.push(alt % 2 === 0 ? 0xec : 0x11);
  }

  // ── Blocks and interleave ────────────────────────────────────────────────
  // Every block is the same length for v1-6 at M (see the header), so the
  // interleave is a plain column-major read with no short-block special case.
  const perBlock = totalData / blocks;
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  for (let b = 0; b < blocks; b++) {
    const chunk = Uint8Array.from(stream.slice(b * perBlock, (b + 1) * perBlock));
    dataBlocks.push(chunk);
    eccBlocks.push(rsRemainder(chunk, eccPerBlock));
  }
  const final: number[] = [];
  for (let i = 0; i < perBlock; i++) for (const b of dataBlocks) final.push(b[i]);
  for (let i = 0; i < eccPerBlock; i++) for (const b of eccBlocks) final.push(b[i]);

  // ── Function patterns ─────────────────────────────────────────────────────
  // `grid` holds colour, `fixed` marks every module the data stream must skip
  // (function patterns AND the format-information areas).
  const grid = new Uint8Array(size * size);
  const fixed = new Uint8Array(size * size);
  const set = (r: number, c: number, v: number) => { grid[r * size + c] = v; fixed[r * size + c] = 1; };

  const finder = (top: number, left: number) => {
    // 7×7 finder plus its one-module separator, drawn as an 9×9 window clipped
    // to the grid, so the separator never needs its own loop.
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r, cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const onRing = (r === 0 || r === 6) && c >= 0 && c <= 6;
        const onCol = (c === 0 || c === 6) && r >= 0 && r <= 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        set(rr, cc, onRing || onCol || core ? 1 : 0);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Timing patterns, dark on even indices.
  for (let i = 8; i < size - 8; i++) {
    const v = i % 2 === 0 ? 1 : 0;
    set(6, i, v);
    set(i, 6, v);
  }

  // Alignment patterns — 5×5, skipped where they would sit on a finder.
  const centres = ALIGN[version - 1];
  for (const ar of centres) {
    for (const ac of centres) {
      const nearFinder =
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8);
      if (nearFinder) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const edge = Math.max(Math.abs(r), Math.abs(c));
          set(ar + r, ac + c, edge === 1 ? 0 : 1);
        }
      }
    }
  }

  // The dark module — always at (4·version + 9, 8), always dark.
  set(4 * version + 9, 8, 1);

  // Reserve the two format-information strips before laying data. Colour is
  // written after a mask is chosen; marking them fixed now is what keeps the
  // data stream from running through them.
  //
  // The strips are ROW 8 and COLUMN 8 — never row 6 or column 6, which are the
  // timing patterns and are already fixed above. Each `if (!fixed[...])` guard
  // is there for exactly the two crossings (row 8 × column 6, row 6 × column 8)
  // where a format strip runs over a timing module: timing wins, because its
  // colour is load-bearing for the scanner's grid alignment.
  for (let i = 0; i < 9; i++) {
    if (!fixed[8 * size + i]) set(8, i, 0);
    if (!fixed[i * size + 8]) set(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    if (!fixed[8 * size + (size - 1 - i)]) set(8, size - 1 - i, 0);
    if (!fixed[(size - 1 - i) * size + 8]) set(size - 1 - i, 8, 0);
  }

  // ── Data placement: two columns at a time, right to left, skipping col 6 ──
  let bitIndex = 0;
  const nextBit = () => {
    const byte = final[bitIndex >> 3];
    const bit = byte === undefined ? 0 : (byte >>> (7 - (bitIndex & 7))) & 1;
    bitIndex++;
    return bit;
  };
  const dataCells: Array<[number, number]> = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the vertical timing column is never a data column
    // Direction alternates per column pair. Keyed off `right` itself, not off a
    // loop counter, because the 6→5 skip above breaks the counter's parity.
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (fixed[r * size + c]) continue;
        grid[r * size + c] = nextBit();
        dataCells.push([r, c]);
      }
    }
  }

  // ── Mask selection ────────────────────────────────────────────────────────
  // All eight are built and scored; the spec's penalty rules are the tiebreak,
  // and matching a reference encoder's CHOICE is part of what check_qr.py
  // asserts — a different mask still scans, but a difference means one of the
  // two scorers is wrong.
  let best = -1;
  let bestScore = Infinity;
  let bestGrid: Uint8Array | null = null;
  for (let m = 0; m < 8; m++) {
    const trial = Uint8Array.from(grid);
    for (const [r, c] of dataCells) {
      if (maskAt(m, r, c)) trial[r * size + c] ^= 1;
    }
    // Format info has to be in place before scoring: it is a sixth of the
    // modules along two strips and rule 1 reads straight through them.
    writeFormat(trial, size, m);
    const sc = penalty(trial, size);
    if (sc < bestScore) { bestScore = sc; best = m; bestGrid = trial; }
  }
  // `mask` is returned ONLY so check_qr.py can assert it against the reference
  // encoder. Nothing in the app reads it, and nothing should: two encoders can
  // pick different masks and both scan. A mismatch is a bug in a penalty rule,
  // which is worth knowing about, not a bug in the code that renders.
  return { size, grid: bestGrid!, mask: best };
}

/**
 * Stamp the 15 format bits into both strips.
 *
 * ⚠️ THE LAYOUT IS NOT SYMMETRIC, so a transposed copy of it is a real bug and
 * not a rotation: the low bits of copy 1 run DOWN column 8 and the high bits run
 * LEFT along row 8, while copy 2 reverses that — low bits along row 8 at the
 * right edge, high bits up column 8 at the bottom. Writing (row, col) the wrong
 * way round produces a code that still looks like a QR and never scans. Indices
 * below are `row * size + col`, and they are asserted module-for-module against
 * a reference encoder by tools/check_qr.py.
 */
function writeFormat(g: Uint8Array, size: number, mask: number) {
  const f = formatBits(mask);
  const bit = (i: number) => (f >>> i) & 1;
  // Copy 1 — wrapped around the top-left finder.
  for (let i = 0; i <= 5; i++) g[i * size + 8] = bit(i);          // col 8, rows 0-5
  g[7 * size + 8] = bit(6);                                        // col 8, row 7
  g[8 * size + 8] = bit(7);                                        // the corner
  g[8 * size + 7] = bit(8);                                        // row 8, col 7
  for (let i = 9; i <= 14; i++) g[8 * size + (14 - i)] = bit(i);   // row 8, cols 5-0
  // Copy 2 — split between the other two finders.
  for (let i = 0; i <= 7; i++) g[8 * size + (size - 1 - i)] = bit(i);   // row 8, right edge
  for (let i = 8; i <= 14; i++) g[(size - 15 + i) * size + 8] = bit(i); // col 8, bottom
}

/**
 * The matrix as an SVG path string, one `M…h1v1h-1z` per dark module, plus the
 * viewBox side length including the mandatory 4-module quiet zone.
 *
 * A path rather than one <rect> per module because a v5 code is 1,369 modules
 * and roughly half are dark: 700 elements is a visible paint cost on a mid-range
 * phone, and this is rendered inside a dashboard that is already heavy.
 */
export function qrPath(text: string, quiet = 4): { d: string; side: number } {
  const { size, grid } = encodeQR(text);
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r * size + c]) parts.push("M" + (c + quiet) + " " + (r + quiet) + "h1v1h-1z");
    }
  }
  return { d: parts.join(""), side: size + quiet * 2 };
}
