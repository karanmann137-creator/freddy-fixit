#!/usr/bin/env python3
"""Prove src/lib/qr.ts module-for-module against a reference QR encoder.

WHY THIS FILE EXISTS. A QR with one wrong module does not look wrong. It looks
exactly like a QR and simply does not scan, and the person who discovers that is
a contractor standing at a client's door. There is no visual review that catches
it and no typecheck that catches it, so the encoder is proven mechanically or it
is not proven at all.

It is NOT part of the ship gate and NOT run by CI. `segno` is a sandbox-only
dependency and must never enter this repo's dependency tree -- the whole reason
qr.ts is hand-written is that the app has six runtime dependencies and a payment
screen is not where the seventh gets added. Run this by hand after ANY edit to
src/lib/qr.ts:

    pip install segno --break-system-packages
    npm --prefix . exec -- tsx tools/check_qr.py   # no -- see below

Actually simpler, and what this script does itself: it shells out to node with a
tiny ESM shim that imports the TypeScript after stripping its types, so there is
nothing to install on the JS side either. Just:

    python3 tools/check_qr.py

WHAT IT ASSERTS, in order of how much each one matters:
  1. Every module of the final matrix matches segno's, for every payload below.
     This is the assertion that matters; everything else is diagnosis.
  2. The chosen mask matches. Two encoders may legitimately differ here and both
     scan, so a mismatch is reported as a FAILURE anyway -- not because the code
     would not work, but because it means one of the four penalty rules is wrong,
     and the next payload is the one where that stops being cosmetic.
  3. The chosen version matches, which is really a test of the capacity table.

The payload list deliberately includes the real shape (a pay link carrying a
uuid), both ends of every version boundary, and the byte-vs-ascii case, because
the length header is in BYTES and a multibyte character is where an off-by-one
in the capacity check would hide.
"""

import json
import os
import re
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
    # Shortest useful, and a single character.
    "x",
    "https://freddyfixit.ca",
    # Multibyte: the length header counts BYTES, not characters.
    "café über — éèê",
    # Characters that must survive JSON round-tripping into node.
    'quote" backslash\\ newline-free',
]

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


def ours(payloads):
    """Run the REAL src/lib/qr.ts -- byte-for-byte, not a transformed copy.

    Node >= 22.18 strips TypeScript type annotations natively, so the file under
    test is the file that ships. An earlier version of this script hand-rolled a
    regex type-stripper, which is a trap: a checker that quietly tests a mangled
    copy of its subject is worse than no checker at all, and a stripper is exactly
    the kind of code that mangles silently. The copy into a temp directory is only
    so the shim can sit beside it; the bytes are unchanged.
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
            sys.exit(
                "node failed (needs Node >= 22.18 for native type stripping; this "
                "is `node --version` " + node_version() + "):\n" + p.stderr
            )
        return json.loads(p.stdout)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def node_version():
    try:
        return subprocess.run(
            ["node", "--version"], capture_output=True, text=True
        ).stdout.strip()
    except Exception:
        return "not found"


def theirs(payload):
    """segno's matrix for the same constraints: byte mode, ECC M, v1-6."""
    try:
        q = segno.make(payload, error="m", mode="byte", micro=False, version=None)
    except Exception as e:  # payload too long for any version, or mode refused
        return None, None, None, str(e)
    if q.version > 6:
        return None, q.version, None, "needs version " + str(q.version)
    rows = [list(r) for r in q.matrix]
    return rows, q.version, q.mask, None


def main():
    results = ours(PAYLOADS)
    failures = []
    checked = 0

    for payload, got in zip(PAYLOADS, results):
        label = payload if len(payload) <= 46 else payload[:43] + "..."
        ref_rows, ref_version, ref_mask, ref_err = theirs(payload)

        # The two encoders must agree about REFUSAL as well as about matrices.
        if ref_rows is None:
            if got["ok"]:
                failures.append(
                    "[" + label + "] we encoded it at v"
                    + str((got["size"] - 17) // 4) + "; segno says: " + str(ref_err)
                )
            continue
        if not got["ok"]:
            failures.append(
                "[" + label + "] we refused (" + got["error"]
                + ") but segno encoded it at v" + str(ref_version)
            )
            continue

        checked += 1
        our_version = (got["size"] - 17) // 4
        if our_version != ref_version:
            failures.append(
                "[" + label + "] version " + str(our_version)
                + " vs segno " + str(ref_version) + " -- capacity table is wrong"
            )
            continue
        if got["mask"] != ref_mask:
            failures.append(
                "[" + label + "] mask " + str(got["mask"]) + " vs segno "
                + str(ref_mask) + " -- a penalty rule disagrees"
            )
            # Keep going: the matrix comparison below localises it.

        size = got["size"]
        if len(ref_rows) != size:
            failures.append(
                "[" + label + "] size " + str(size) + " vs segno " + str(len(ref_rows))
            )
            continue
        bad = []
        for r in range(size):
            for c in range(size):
                if got["grid"][r * size + c] != ref_rows[r][c]:
                    bad.append((r, c))
        if bad:
            shown = ", ".join("(" + str(r) + "," + str(c) + ")" for r, c in bad[:8])
            failures.append(
                "[" + label + "] v" + str(our_version) + " mask " + str(got["mask"])
                + ": " + str(len(bad)) + " of " + str(size * size)
                + " modules differ, first at " + shown
            )

    print("payloads encoded and compared: " + str(checked) + " of " + str(len(PAYLOADS)))
    if failures:
        print("\nFAIL -- " + str(len(failures)) + " problem(s):\n")
        for f in failures:
            print("  " + f)
        sys.exit(1)
    print("OK -- every module matches segno, mask and version included.")


if __name__ == "__main__":
    main()
