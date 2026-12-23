#!/usr/bin/env python3
"""Prove src/lib/qr.ts by DECODING what it produces.

WHY THIS FILE EXISTS. A QR with one wrong module does not look wrong. It looks
exactly like a QR and simply does not scan, and the person who discovers that is
a contractor standing at a client's door. There is no visual review that catches
it and no typecheck that catches it, so the encoder is proven mechanically or it
is not proven at all.

    python3 tools/check_qr.py

It is NOT part of the ship gate and NOT run by CI. `segno` is a sandbox-only
dependency and must never enter this repo's dependency tree -- the whole reason
qr.ts is hand-written is that the app has six runtime dependencies and a payment
screen is not where the seventh gets added. Run this by hand after ANY edit to
src/lib/qr.ts:

    pip install segno --break-system-packages
    python3 tools/check_qr.py

─────────────────────────────────────────────────────────────────────────────
⚠️ THE ORACLE IS A DECODER, NOT ANOTHER ENCODER -- AND THAT COST TWO ROUNDS OF
WRONG DIAGNOSIS TO LEARN (2026-12-22).

The obvious design is "encode the same payload with segno and compare every
module". It does not work, for two separate reasons, and both reported a correct
encoder as hundreds of differing modules:

  1. `segno.make(error="m")` returns an ECC **H** code. `boost_error=True` is
     segno's default and silently raises the correction level to the highest one
     that fits the version it already chose, so a short payload comes back as
     "1-H" with a different format string, a different ECC codeword count and a
     different matrix. `boost_error=False` is load-bearing; the giveaway symptom
     is `q.designator`.
  2. Even corrected, **segno's padding is non-canonical.** Its
     `write_padding_bits()` is called unconditionally, so when the bit stream is
     already byte-aligned it appends a whole zero codeword before the 0xEC/0x11
     pad run. Byte-mode data bits are always 4 + 8 + 8L + 4 = 16 + 8L, i.e.
     always a multiple of 8 -- so segno does this on essentially EVERY payload.
     Different data means different ECC, which means different penalty scores,
     which means a legitimately different mask and a legitimately different
     matrix. Ours is the spec-correct padding; segno's code still scans.

So two encoders agreeing is neither necessary nor sufficient. What actually
matters is "does it scan", and the only thing that answers that is a decoder.

THE CHAIN OF TRUST, in order, because the decoder below is written by the same
hand as the encoder and that would otherwise be circular:

  1. The decoder is proven against **segno's** matrices first, every run
     (`check_decoder`). segno is a mature third-party encoder; if the decoder
     reads back all of segno's codes -- text, version and mask -- then the
     decoder is correct independently of qr.ts. A failure here means the
     DECODER is broken, not the encoder; the message says so.
  2. Only then is qr.ts decoded. A successful decode proves, in one assertion,
     the module placement, the mask pattern, both copies of the format
     information, the dark module, the block interleave, and the Reed-Solomon
     codewords -- because the decoder recomputes the RS remainder per block and
     refuses a mismatch rather than correcting it.
  3. Version is compared against segno, which is really a test of the capacity
     table. segno's pad quirk cannot corrupt this: a spare codeword does not
     change which version a payload fits in at these sizes.
  4. Refusal is compared against segno too -- the two must agree about a payload
     being too long, not only about matrices.

The payload list deliberately includes the real shape (a pay link carrying a
uuid), both ends of every version boundary, and the byte-vs-ascii case, because
the length header is in BYTES and a multibyte character is where an off-by-one
in the capacity check would hide.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid

try:
    import segno
except ImportError:
    sys.exit("segno not installed. Run: pip install segno --break-system-packages")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QR_TS = os.path.join(ROOT, "src", "lib", "qr.ts")

BASE = "https://freddyfixit.ca/client-dashboard?job="

PAYLOADS = [
    # The real thing, three times over with different uuids -- the mask choice
    # depends on the data, so one sample proves one mask, not the selector.
    BASE + str(uuid.UUID(int=0)),
    BASE + str(uuid.UUID(int=(1 << 127) - 1)),
    BASE + "7f3a1c92-4b8e-4d21-9a60-2e5c8f10b4d7",
    # Version boundaries. At ECC M the data capacities are 16/28/44/64/86/108
    # codewords, and the header eats two, so these are the last payload that
    # fits each version and the first that does not.
    "A" * 14, "A" * 15,
    "A" * 26, "A" * 27,
    "A" * 42, "A" * 43,
    "A" * 62, "A" * 63,
    "A" * 84, "A" * 85,
    "A" * 106,
    # One byte past the last version, and far past it. Both must be REFUSED --
    # by us and by segno, which at v1-6 only has nowhere to put them.
    "A" * 107,
    # Shortest useful, and a single character.
    "x",
    "https://freddyfixit.ca",
    # Multibyte: the length header counts BYTES, not characters.
    "café über — éèê",
    # Characters that must survive JSON round-tripping into node.
    'quote" backslash\\ newline-free',
]


# ═════════════════════════════════════════════════════════════════════════
# The decoder. Written from the spec, not from qr.ts -- see the chain of
# trust above. v1-6, byte mode, ECC M only, which is exactly what qr.ts emits.
# ═════════════════════════════════════════════════════════════════════════

EXP = [0] * 512
LOG = [0] * 256
_x = 1
for _i in range(255):
    EXP[_i] = _x
    LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D          # the QR primitive polynomial
for _i in range(255, 512):
    EXP[_i] = EXP[_i - 255]


def gmul(a, b):
    if a == 0 or b == 0:
        return 0
    return EXP[LOG[a] + LOG[b]]


def gen_poly(n):
    """(x - a^0)(x - a^1)...(x - a^(n-1)), highest degree first, leading 1.

    The inner loop runs DOWNWARD on purpose: it reads p[j] to write p[j+1], so
    ascending would read a coefficient the previous step had already mutated.
    Sanity value: gen_poly(10) == [1,216,194,159,111,199,94,95,113,157,193].
    """
    p = [1]
    for i in range(n):
        p = p + [0]
        for j in range(len(p) - 2, -1, -1):
            p[j + 1] ^= gmul(p[j], EXP[i])
    return p


def rs_remainder(data, n):
    g = gen_poly(n)
    rem = [0] * n
    for d in data:
        f = d ^ rem[0]
        rem = rem[1:] + [0]
        for i in range(n):
            rem[i] ^= gmul(g[i + 1], f)
    return rem


# version -> (total data codewords, blocks, ECC codewords per block) at ECC M.
# At M every version 1-6 has equal-sized blocks, so there is no group-1/group-2
# split to handle -- that starts at other levels and higher versions.
V_M = {1: (16, 1, 10), 2: (28, 1, 16), 3: (44, 1, 26),
       4: (64, 2, 18), 5: (86, 2, 24), 6: (108, 4, 16)}
ALIGN = {1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34]}


def _format_strings():
    """All 32 valid 15-bit format strings: BCH(15,5) over 0x537, XOR 0x5412."""
    out = {}
    for ecc in range(4):
        for mask in range(8):
            d = (ecc << 3) | mask
            rem = d << 10
            while rem.bit_length() > 10:
                rem ^= 0x537 << (rem.bit_length() - 11)
            out[((d << 10) | rem) ^ 0x5412] = (ecc, mask)
    return out


FMT = _format_strings()


def function_map(size, version):
    """Every module that is NOT data: finders, separators, timing, alignment,
    both format strips and the dark module."""
    f = [[False] * size for _ in range(size)]

    def rect(r0, c0, h, w):
        for r in range(r0, r0 + h):
            for c in range(c0, c0 + w):
                if 0 <= r < size and 0 <= c < size:
                    f[r][c] = True

    for (r0, c0) in ((0, 0), (0, size - 8), (size - 8, 0)):
        rect(r0, c0, 8, 8)                      # finder + separator
    for i in range(size):
        f[6][i] = True
        f[i][6] = True                          # timing
    for r in ALIGN[version]:
        for c in ALIGN[version]:
            if (r < 9 and c < 9) or (r < 9 and c > size - 10) or (r > size - 10 and c < 9):
                continue                        # would collide with a finder
            rect(r - 2, c - 2, 5, 5)
    for i in range(9):
        f[8][i] = True
        f[i][8] = True
    for i in range(8):
        f[8][size - 1 - i] = True
        f[size - 1 - i][8] = True
    f[size - 8][8] = True                       # dark module
    return f


def mask_at(m, r, c):
    if m == 0:
        return (r + c) % 2 == 0
    if m == 1:
        return r % 2 == 0
    if m == 2:
        return c % 3 == 0
    if m == 3:
        return (r + c) % 3 == 0
    if m == 4:
        return ((r // 2) + (c // 3)) % 2 == 0
    if m == 5:
        return (r * c) % 2 + (r * c) % 3 == 0
    if m == 6:
        return ((r * c) % 2 + (r * c) % 3) % 2 == 0
    return ((r + c) % 2 + (r * c) % 3) % 2 == 0


def decode(rows):
    """Return (text, version, mask), or raise with the first thing that is wrong.

    Deliberately does NOT error-correct. Reed-Solomon exists to survive a torn
    or smudged label, and a decoder that silently repairs an encoder's mistake
    is a checker that passes a broken encoder. A mismatch raises.
    """
    size = len(rows)
    if (size - 17) % 4 or not 1 <= (size - 17) // 4 <= 6:
        raise ValueError("bad matrix size %d" % size)
    version = (size - 17) // 4

    # Format info, copy 1: bits 0-5 down column 8, then the three corner
    # modules, then bits 9-14 left along row 8. NOT symmetric -- a transposed
    # writer produces a code that still looks like a QR and never scans, which
    # is exactly the bug this checker was built to catch.
    bits = [rows[i][8] for i in range(6)]
    bits += [rows[7][8], rows[8][8], rows[8][7]]
    bits += [rows[8][14 - i] for i in range(9, 15)]
    val = 0
    for i, b in enumerate(bits):
        val |= (b & 1) << i
    if val not in FMT:
        raise ValueError("format information is not a valid BCH word: "
                         + format(val, "015b"))
    ecc, mask = FMT[val]
    if ecc != 0:
        raise ValueError("format information says ECC level code %d, not M" % ecc)

    # Copy 2 is the redundancy that makes a damaged corner survivable; if the
    # two disagree, one of them was written wrong.
    b2 = [rows[8][size - 1 - i] for i in range(8)]
    b2 += [rows[size - 15 + i][8] for i in range(8, 15)]
    v2 = 0
    for i, b in enumerate(b2):
        v2 |= (b & 1) << i
    if v2 != val:
        raise ValueError("the two format-information copies disagree")
    if rows[size - 8][8] != 1:
        raise ValueError("the dark module at (%d,8) is light" % (size - 8))

    fn = function_map(size, version)

    # Two columns at a time, right to left, skipping column 6 (timing), with
    # the direction keyed off `right` rather than a loop counter -- the 6->5
    # skip breaks a counter's parity.
    stream = []
    right = size - 1
    while right >= 1:
        if right == 6:
            right = 5
        upward = ((right + 1) & 2) == 0
        for i in range(size):
            r = (size - 1 - i) if upward else i
            for c in (right, right - 1):
                if fn[r][c]:
                    continue
                v = rows[r][c]
                if mask_at(mask, r, c):
                    v ^= 1
                stream.append(v)
        right -= 2

    cw = []
    for i in range(len(stream) // 8):
        b = 0
        for j in range(8):
            b = (b << 1) | stream[i * 8 + j]
        cw.append(b)

    ndata, nblk, necc = V_M[version]
    if len(cw) < ndata + nblk * necc:
        raise ValueError("only %d codewords read, need %d" % (len(cw), ndata + nblk * necc))
    cw = cw[:ndata + nblk * necc]

    per = ndata // nblk
    blocks = [[] for _ in range(nblk)]
    for i in range(per):
        for b in range(nblk):
            blocks[b].append(cw[i * nblk + b])
    eccs = [[] for _ in range(nblk)]
    for i in range(necc):
        for b in range(nblk):
            eccs[b].append(cw[ndata + i * nblk + b])
    for b in range(nblk):
        if rs_remainder(blocks[b], necc) != eccs[b]:
            raise ValueError("Reed-Solomon mismatch in block %d of %d" % (b + 1, nblk))

    data = [x for blk in blocks for x in blk]
    bitstr = []
    for d in data:
        for j in range(7, -1, -1):
            bitstr.append((d >> j) & 1)

    def take(n, pos):
        v = 0
        for i in range(n):
            v = (v << 1) | bitstr[pos + i]
        return v, pos + n

    mode, p = take(4, 0)
    if mode != 4:
        raise ValueError("mode indicator is %d, not byte (4)" % mode)
    ln, p = take(8, p)
    out = bytearray()
    for _ in range(ln):
        b, p = take(8, p)
        out.append(b)
    return out.decode("utf-8"), version, mask


# ═════════════════════════════════════════════════════════════════════════
# Step 1: prove the decoder against segno, so step 2 is not circular.
# ═════════════════════════════════════════════════════════════════════════

def segno_matrix(payload):
    """segno's matrix for the same constraints: byte mode, ECC M, v1-6.

    Returns (rows, version, mask) or (None, None, None) when segno refuses or
    needs a version we do not emit. `boost_error=False` is load-bearing -- see
    the module docstring.
    """
    try:
        q = segno.make(payload, error="m", mode="byte", micro=False, version=None,
                       boost_error=False)
    except Exception:
        return None, None, None
    if q.error != "M" or q.version > 6:
        return None, None, None
    return [[1 if v else 0 for v in r] for r in q.matrix], q.version, q.mask


def format_strip(size):
    """The modules that carry format information (plus the dark module).

    Excluded from the function-pattern comparison below because they depend on
    the chosen mask, and two encoders may legitimately choose different masks.
    `decode()` already validates them as a BCH word and cross-checks the two
    copies against each other, which is stronger than comparing them to segno.
    """
    s = set()
    for i in range(9):
        s.add((8, i))
        s.add((i, 8))
    for i in range(8):
        s.add((8, size - 1 - i))
        s.add((size - 1 - i, 8))
    return s


def function_pattern_diff(rows, ref_rows):
    """Modules the decoder never reads, compared against segno's.

    ⚠️ WHY THIS EXISTS AS A SECOND ASSERTION. A decode success does NOT cover
    the function patterns: `decode()` skips every one of them by construction,
    so flipping a module inside an alignment pattern decodes perfectly and this
    checker said OK (verified by hand, 2026-12-22). A real scanner uses the
    alignment and timing patterns to find and de-skew the symbol before it
    reads a single data bit, so a wrong one is a code that fails to be located
    on a phone held at an angle while passing every arithmetic test here.

    These modules are purely positional -- finders, separators, timing and
    alignment depend on the version and nothing else -- so segno's padding
    quirk cannot corrupt the comparison. This is the ONE thing segno is a
    trustworthy oracle for.
    """
    size = len(rows)
    skip = format_strip(size)
    fn = function_map(size, (size - 17) // 4)
    bad = []
    for r in range(size):
        for c in range(size):
            if not fn[r][c] or (r, c) in skip:
                continue
            if rows[r][c] != ref_rows[r][c]:
                bad.append((r, c))
    return bad


def check_decoder():
    """Every segno code this decoder can be shown must read back exactly."""
    problems = []
    tried = 0
    for payload in PAYLOADS:
        rows, ver, mask = segno_matrix(payload)
        if rows is None:
            continue
        tried += 1
        try:
            text, v, m = decode(rows)
        except Exception as e:
            problems.append("segno %d-M [%s]: %s" % (ver, payload[:30], e))
            continue
        if text != payload:
            problems.append("segno %d-M [%s]: decoded as %r" % (ver, payload[:30], text[:40]))
        elif v != ver or m != mask:
            problems.append("segno %d-M [%s]: read v%d mask %d, segno says v%d mask %d"
                            % (ver, payload[:30], v, m, ver, mask))
    return tried, problems


# ═════════════════════════════════════════════════════════════════════════
# Step 2: run the REAL src/lib/qr.ts and decode what it produces.
# ═════════════════════════════════════════════════════════════════════════

SHIM = r"""
import { encodeQR } from "./qr.ts";
const payloads = JSON.parse(process.argv[2]);
const out = payloads.map((p) => {
  try {
    const { size, grid, mask } = encodeQR(p);
    return { ok: true, size, mask, grid: Array.from(grid) };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});
process.stdout.write(JSON.stringify(out));
"""


def node_version():
    try:
        return subprocess.run(["node", "--version"], capture_output=True,
                              text=True).stdout.strip()
    except Exception:
        return "not found"


def ours(payloads):
    """Run the REAL src/lib/qr.ts -- byte-for-byte, not a transformed copy.

    Node >= 22.18 strips TypeScript type annotations natively, so the file under
    test is the file that ships. An earlier version of this script hand-rolled a
    regex type-stripper, which is a trap: a checker that quietly tests a mangled
    copy of its subject is worse than no checker at all, and a stripper is
    exactly the kind of code that mangles silently. The copy into a temp
    directory is only so the shim can sit beside it; the bytes are unchanged.
    """
    tmp = tempfile.mkdtemp(prefix="qrcheck-")
    try:
        shutil.copyfile(QR_TS, os.path.join(tmp, "qr.ts"))
        with open(os.path.join(tmp, "run.mjs"), "w", encoding="utf-8") as f:
            f.write(SHIM)
        p = subprocess.run(
            ["node", "--experimental-strip-types", "--no-warnings",
             os.path.join(tmp, "run.mjs"), json.dumps(payloads)],
            capture_output=True, text=True,
        )
        if p.returncode != 0:
            sys.exit("node failed (needs Node >= 22.18 for native type stripping; "
                     "`node --version` is " + node_version() + "):\n" + p.stderr)
        return json.loads(p.stdout)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    tried, problems = check_decoder()
    if problems:
        print("THE DECODER IS BROKEN, NOT THE ENCODER -- it failed to read back")
        print("segno's own codes, so nothing it says about qr.ts means anything:\n")
        for p in problems:
            print("  " + p)
        sys.exit(1)
    print("decoder verified against segno on %d codes" % tried)

    results = ours(PAYLOADS)
    failures = []
    decoded = 0

    for payload, got in zip(PAYLOADS, results):
        label = payload if len(payload) <= 46 else payload[:43] + "..."
        ref_rows, ref_version, _ = segno_matrix(payload)

        # The two encoders must agree about REFUSAL as well as about content.
        if ref_rows is None:
            if got["ok"]:
                failures.append("[%s] we encoded it at v%d; segno will not encode it "
                                "at ECC M within v1-6"
                                % (label, (got["size"] - 17) // 4))
            continue
        if not got["ok"]:
            failures.append("[%s] we refused (%s) but segno encoded it at v%d"
                            % (label, got["error"], ref_version))
            continue

        size = got["size"]
        grid = got["grid"]
        rows = [[grid[r * size + c] for c in range(size)] for r in range(size)]
        try:
            text, version, mask = decode(rows)
        except Exception as e:
            failures.append("[%s] v%d does not decode: %s"
                            % (label, (size - 17) // 4, e))
            continue

        decoded += 1
        if text != payload:
            failures.append("[%s] decodes as %r" % (label, text[:46]))
        elif version != ref_version:
            failures.append("[%s] version %d vs segno %d -- capacity table is wrong"
                            % (label, version, ref_version))
        elif mask != got["mask"]:
            # Not a scanning fault, but it means encodeQR is reporting a mask it
            # did not actually write, and that report is what this file asserts.
            failures.append("[%s] matrix is masked with %d but encodeQR reported %d"
                            % (label, mask, got["mask"]))

        bad = function_pattern_diff(rows, ref_rows)
        if bad:
            shown = ", ".join("(%d,%d)" % rc for rc in bad[:8])
            failures.append("[%s] v%d: %d function-pattern module(s) differ from "
                            "segno (finder/timing/alignment), first at %s"
                            % (label, version, len(bad), shown))

    print("payloads encoded and decoded: %d of %d" % (decoded, len(PAYLOADS)))
    if failures:
        print("\nFAIL -- %d problem(s):\n" % len(failures))
        for f in failures:
            print("  " + f)
        sys.exit(1)
    print("OK -- every code decodes back to its payload, with the right version,")
    print("     valid format information in both copies, and Reed-Solomon that")
    print("     checks out block by block. It will scan.")


if __name__ == "__main__":
    main()
