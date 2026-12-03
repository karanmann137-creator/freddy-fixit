#!/usr/bin/env python3
"""
ship.py -- build the one-command installer the owner runs to deploy.

THE MODEL CHANGED. Read this before editing.

The assistant's workspace mount IS this repository -- the same directory the
installer does `cd ~/freddy-fixit` into. So the assistant edits files here
directly and the installer no longer carries a base64 copy of anything. It is
now ~1KB of gates instead of ~500KB of payload.

That deletes an entire documented failure class BY CONSTRUCTION rather than by
checking for it:

  - decode corruption (`base64 -d file` vs `base64 -d < file`)  -- no decode
  - 0-byte truncation from a redirect onto the destination      -- no redirect
  - superset installers silently reverting newer work           -- no payload
  - round-trip verification of installer vs source              -- they are one file

But it introduces exactly ONE new sharp edge, and it is sharp:

  *** THE WORKING TREE IS NOW THE ONLY COPY OF THE CHANGE. ***

  In the old model the installer carried the payload, so `git checkout -- .`
  on failure was free -- re-running the script restored everything. Now a
  blanket revert DESTROYS the work with nothing to redo it from. The emitted
  installer therefore NEVER runs a bare `git checkout -- .`; its failure trap
  restores ONLY the paths it deleted, by name.

What the assistant cannot do from the sandbox: delete files, and run git write
operations (git must unlink .git/index.lock and the mount refuses unlink).
So git and deletion both live in the installer, which runs on the owner's
machine with full permissions.

Usage:
    python3 tools/ship.py --message "what changed" \
        [--delete path ...] [--delete-untracked path ...] \
        [--allow-behind] [--skip-typecheck] [-o apply-x.sh]
"""

import argparse
import datetime
import base64
import json
import os
import re
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# Critical mounts. The table has exactly ONE copy, in tools/check_mounts.py,
# because CI runs that script on every push and this script runs it at ship
# time -- two readers of one table. A second pasted copy here is how upsertMeta
# ended up byte-identical across six SEO routes and then drifted.
# ---------------------------------------------------------------------------
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_legal  # noqa: E402
import check_mounts  # noqa: E402
import check_tokens  # noqa: E402
import check_ux  # noqa: E402

INVARIANTS = check_mounts.INVARIANTS

# Files that must never be deleted, whatever the reference scan says.
UNDELETABLE = set(INVARIANTS) | {
    "CLAUDE.md",
    "src/CLAUDE.md",
    "supabase/CLAUDE.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.check.json",
    "vite.config.ts",
    "index.html",
    "vercel.json",
    ".gitignore",
    "tools/ship.py",
}

# The repo is PUBLIC. These must never reach a commit.
SECRET_PATTERNS = [
    (r"sk_live_[A-Za-z0-9]{10,}", "Stripe live secret key"),
    (r"sk_test_[A-Za-z0-9]{10,}", "Stripe test secret key"),
    (r"rk_live_[A-Za-z0-9]{10,}", "Stripe restricted key"),
    (r"whsec_[A-Za-z0-9]{10,}", "Stripe webhook secret"),
    (r"sk-ant-[A-Za-z0-9\-_]{10,}", "Anthropic API key"),
    (r"re_[A-Za-z0-9]{20,}", "Resend API key"),
    (r"SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*[\"'][^\"']{20,}", "inline service-role key"),
]

JWT_RE = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}")


def find_service_role_jwt(text):
    """A JWT on its own is fine -- the anon key IS a JWT and ships in the
    browser bundle on purpose. Only the service_role claim is a leak, so decode
    the payload and look at the claim rather than matching the shape."""
    for m in JWT_RE.finditer(text):
        payload = m.group(1)
        payload += "=" * (-len(payload) % 4)
        try:
            claims = json.loads(base64.urlsafe_b64decode(payload))
        except Exception:
            continue
        if isinstance(claims, dict) and claims.get("role") == "service_role":
            return True
    return False


def git(*args, check=True):
    r = subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True)
    if check and r.returncode != 0:
        die("git " + " ".join(args) + " failed:\n" + (r.stderr or r.stdout))
    return r.stdout


def die(msg):
    print("\nREFUSED: " + msg + "\n", file=sys.stderr)
    sys.exit(1)


def ok(msg):
    print("  ok   " + msg)


# ---------------------------------------------------------------------------
# 1. Freshness. The mount is the live repo, so "stale clone" now means the
#    owner pushed from somewhere else and this tree hasn't caught up. Shipping
#    on top of that is how a superset installer used to revert newer work; the
#    mechanism is gone but the hazard of committing against an old base is not.
# ---------------------------------------------------------------------------
def check_fresh(allow_behind):
    subprocess.run(["git", "-C", REPO, "fetch", "--quiet", "origin", "main"],
                   capture_output=True, text=True)
    counts = git("rev-list", "--left-right", "--count", "origin/main...HEAD", check=False).strip()
    try:
        behind, ahead = (int(x) for x in counts.split())
    except ValueError:
        print("  warn origin/main unreadable -- could not check freshness")
        return
    if behind and not allow_behind:
        die("this tree is %d commit(s) behind origin/main.\n"
            "  Run:  cd ~/freddy-fixit && git pull\n"
            "  then re-read the files you changed. Pass --allow-behind only if\n"
            "  you are deliberately reverting." % behind)
    if behind:
        print("  warn %d commit(s) behind origin/main (--allow-behind given)" % behind)
    if ahead:
        print("  warn %d local commit(s) not yet pushed -- they will go up too" % ahead)
    ok("up to date with origin/main")


# ---------------------------------------------------------------------------
# 2. What changed. Parse porcelain RAW -- do not strip the line, because the
#    status column is two characters wide and stripping eats it, which
#    truncates the first character of the first filename.
# ---------------------------------------------------------------------------
def changed_files():
    added, removed = [], []
    for line in git("status", "--porcelain").splitlines():
        if not line:
            continue
        code, path = line[:2], line[3:]
        if " -> " in path:                       # rename
            path = path.split(" -> ", 1)[1]
        path = path.strip('"')
        if code in (" D", "D ", "DD"):
            removed.append(path)
        elif path.endswith("/"):
            # An untracked DIRECTORY. Expand it through git rather than walking
            # it by hand, so .gitignore is honoured -- a hand-rolled walk picks
            # up __pycache__, .DS_Store and anything else the ignore file
            # already excludes, and then reports them as part of the change.
            listed = git("ls-files", "--others", "--exclude-standard", "--", path)
            added += [x for x in listed.splitlines() if x]
        else:
            added.append(path)
    return sorted(set(added)), sorted(set(removed))


# ---------------------------------------------------------------------------
# 3. Secrets.
# ---------------------------------------------------------------------------
def check_secrets(paths):
    for p in paths:
        full = os.path.join(REPO, p)
        if not os.path.isfile(full):
            continue
        try:
            text = open(full, encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        for pat, label in SECRET_PATTERNS:
            if re.search(pat, text):
                die("%s appears in %s.\n  The repo is PUBLIC. Remove it before shipping." % (label, p))
        if find_service_role_jwt(text):
            die("a JWT with role=service_role appears in %s.\n"
                "  The repo is PUBLIC. Remove it before shipping." % p)
    ok("no secrets in %d changed file(s)" % len(paths))


# ---------------------------------------------------------------------------
# 4. Critical mounts.
# ---------------------------------------------------------------------------
def check_invariants(paths):
    # Checked over the WHOLE tree, not just `paths`. Until 2026-11-04 this only
    # looked at files the ship happened to touch, which meant a mount dropped by
    # any other route -- a hand edit, a half-applied installer, a bad merge --
    # was never looked at again. The thing it catches is silent in the product,
    # so "we'd have noticed" is not available as a backstop.
    for p in paths:
        if p in INVARIANTS:
            full = os.path.join(REPO, p)
            if os.path.isfile(full):
                text = open(full, encoding="utf-8", errors="ignore").read()
                if len(text) < 400:
                    die("%s is only %d bytes. That is the 0-byte-truncation shape (b1361b6);\n"
                        "  esbuild will build it fine and every visitor will crash at runtime."
                        % (p, len(text)))

    misses = check_mounts.check(REPO)
    if misses:
        lines = "\n".join("  %s  missing: %s" % (rel, needle) for rel, needle in misses)
        die("critical mount(s) missing:\n%s\n"
            "  Dropping a mount is how fa5e2b5 made every job unpayable." % lines)
    total = sum(len(v) for v in INVARIANTS.values())
    ok("critical mounts intact (%d needle(s) across %d file(s), whole tree)"
       % (total, len(INVARIANTS)))


# ---------------------------------------------------------------------------
# 4b. Theme tokens and the three checkable UX laws.
#
# Same shape as the mounts gate above, and here for the same reason: both of
# these catch defects with NO runtime symptom -- a navy band rendering the
# light theme, a field with no focus ring, the dark-mode orange painted on the
# off-white ground. Nothing throws, the build is clean, and you find out by
# looking at the site, which on this platform means the owner finds out.
#
# Each module owns its own rules in ONE copy and is imported here rather
# than reimplemented, exactly as check_mounts is. CI runs the same files
# standalone (.github/workflows/typecheck.yml) to cover the pushes that do not
# come through this script.
#
# check_legal rides here for the same reason: a new third-party host reaching
# out of src/ or supabase/functions/ with no row covering it in the Privacy
# Policy is an UNDISCLOSED PROCESSOR, and that failure class is an absence --
# invisible to typecheck, to the build, to platform_health_check() (it is not a
# row) and to the smoke tests. It is also only cheap to catch BEFORE the push:
# afterwards the undisclosed collection has already happened to real visitors.
# It never edits a legal page; it refuses the ship and names the host.
# ---------------------------------------------------------------------------
def check_style_guards():
    for mod, label in ((check_tokens, "theme tokens"),
                       (check_ux, "ux laws"),
                       (check_legal, "legal disclosure")):
        problems = mod.check(REPO)
        if problems:
            die("%s: %d problem(s).\n%s\n"
                "  Run `python3 tools/%s.py` for the full explanation."
                % (label, len(problems),
                   "\n".join("  - " + p.replace("\n      ", "\n    ") for p in problems),
                   mod.__name__))
    ok("theme tokens in parity; ux laws hold (focus rule present, orange ratchet "
       "not risen, no unringed outline:none); every outbound host declared and "
       "both legal pages at the current terms version")


# ---------------------------------------------------------------------------
# 5. Deletion safety. The point of this whole gate: a file is only "useless" if
#    nothing reaches it. A missing icon glyph renders BLANK rather than raising,
#    and a lazy-imported page explodes only at runtime -- so "it still builds"
#    is not evidence. Prove nothing references it.
# ---------------------------------------------------------------------------
SEARCH_ROOTS = ["src", "supabase/functions", "public", "index.html", "package.json", "vercel.json"]


def _grep(needle, skip_paths, roots=None):
    """Return files (outside skip_paths) containing needle."""
    hits = []
    for root in (roots or SEARCH_ROOTS):
        full = os.path.join(REPO, root)
        if os.path.isfile(full):
            candidates = [full]
        elif os.path.isdir(full):
            candidates = []
            for r, _d, files in os.walk(full):
                candidates += [os.path.join(r, f) for f in files]
        else:
            continue
        for c in candidates:
            rel = os.path.relpath(c, REPO)
            if rel in skip_paths:
                continue
            try:
                if needle in open(c, encoding="utf-8", errors="ignore").read():
                    hits.append(rel)
            except Exception:
                continue
    return hits


def _public_twin(p):
    """A byte-identical copy of p living at public/<p>, or None.

    Vite serves ONLY public/. A URL-style reference such as
    src="/onboarding-videos/freddy-client-onboarding.mp4" therefore resolves to
    public/onboarding-videos/freddy-client-onboarding.mp4 and can NEVER reach an
    identically-named file outside public/. Without this, a byte-identical 5MB
    duplicate at the repo root is pinned in the public repo forever by a
    reference that belongs to the copy that actually serves.

    The exemption is granted only on an md5 match, so "same name, different
    file" -- which is a real thing to be afraid of -- is never waived.
    """
    if p.startswith("public/"):
        return None
    twin = os.path.join(REPO, "public", p)
    if not os.path.isfile(twin):
        return None
    import hashlib

    def md5(fp):
        h = hashlib.md5()
        with open(fp, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()

    return os.path.join("public", p) if md5(os.path.join(REPO, p)) == md5(twin) else None


def check_deletions(to_delete):
    if not to_delete:
        return
    skip = set(to_delete)
    for p in to_delete:
        if p in UNDELETABLE:
            die("%s is on the undeletable list. If it really must go, say so in\n"
                "  plain English to the owner and let him decide." % p)
        if not os.path.exists(os.path.join(REPO, p)):
            die("%s does not exist -- nothing to delete. Check the path." % p)

        stem = os.path.splitext(os.path.basename(p))[0]
        # THIRD KIND OF FILE (2026-12-02). An edge function's identity is its
        # DIRECTORY -- the slug Supabase deploys and that every caller invokes --
        # never its filename, because all 55 of them are called index.ts. Taking
        # the stem here greps for "/index", which matches a path in a prose
        # comment, a vercel.json rewrite and another function's own header, so
        # the gate refused the deletion of agent-draft-lead with four confident
        # false positives and would refuse EVERY edge-function deletion the same
        # way. That is the "cries wolf" failure the comment below warns about,
        # reached from a direction it didn't anticipate. Needle on the slug.
        slug = re.match(r"^supabase/functions/([^/]+)/index\.[tj]sx?$", p)
        if slug:
            stem = slug.group(1)
            # AND THE CALLER MAY NOT BE IN THE TREE AT ALL. Most edge functions
            # here are kicked by Postgres (net.http_post to /functions/v1/<slug>)
            # or by pg_cron, so SEARCH_ROOTS holds no evidence either way --
            # needling the slug alone reported "nothing references it" for
            # dispatch-job, which three live callers kick. The old "/index"
            # needle only ever refused that by accident. supabase/schema/ is the
            # generated snapshot of what production actually runs, so it is the
            # one place in the repo that can answer for a DB-side caller.
            # Migrations are deliberately NOT searched: they are an append-only
            # record of the past, so a function retired today stays named in the
            # migration that created it forever, and that would refuse every
            # edge-function deletion permanently. The gate is therefore only as
            # fresh as the snapshot -- which the standing rule already requires
            # be regenerated in the same ship as any DB change.
            db_refs = sorted(set(_grep(stem, skip, roots=["supabase/schema"])))
            if db_refs:
                die("%s is still called from the database:\n    %s\n"
                    "  supabase/schema/ is the snapshot of what production runs, so a\n"
                    "  hit here means a live Postgres function or cron job posts to\n"
                    "  /functions/v1/%s. Removing the function would make that caller\n"
                    "  fail silently -- a net.http_post failure is not an error anyone\n"
                    "  sees. Retire the caller first." % (p, "\n    ".join(db_refs), stem))
        twin = _public_twin(p)
        # The import specifier: "./Foo", "../lib/Foo", "@/components/Foo".
        refs = _grep('"' + stem, skip) + _grep("'" + stem, skip)
        if twin:
            ok("%s: byte-identical to %s, which is the copy the site serves" % (p, twin))
        else:
            # A path-prefixed reference: "./Foo", "../lib/Foo", "/assets/foo.svg".
            #
            # The needle differs by KIND of file, and getting this wrong fails in
            # opposite directions. A TS/TSX import omits the extension
            # (`from "../components/GuideBubble"`), so the stem is the only thing
            # that can match. An asset is referenced by URL and ALWAYS carries the
            # extension (`src="/onboarding-videos/x.mp4"`), so matching on the bare
            # stem there is needlessly loose -- `public/icons.svg` was refused
            # because the word "text/icons/borders" appears in a prose comment in
            # Home.tsx. A gate that cries wolf is a gate someone learns to skip,
            # which is how a real dangling import gets shipped.
            ext = os.path.splitext(p)[1].lower()
            module_ext = ext in (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
            refs += _grep("/" + (stem if module_ext else os.path.basename(p)), skip)
            # And the literal path, for anything referenced as a string (workflows,
            # vercel rewrites, dynamic import()).
            refs += _grep(p, skip)
        refs = sorted(set(refs))
        if refs:
            die("%s is still referenced by:\n    %s\n"
                "  Remove those references first. A dangling import is not always a\n"
                "  build error -- a lazy-loaded page fails only at runtime, in the\n"
                "  browser, for whoever visits that route." % (p, "\n    ".join(refs)))
        ok("%s: nothing references it" % p)


# ---------------------------------------------------------------------------
# 5b. Sweeping spent installers. Every deploy before this one left a ~400KB
#     base64 script in the repo root; 124 of them had accumulated to 43MB. They
#     are one-shot artifacts, already gitignored, and once pushed they are dead
#     weight -- but an UNRUN one is the only copy of an undeployed change, so
#     this keeps the newest few and touches nothing else.
#
#     It only ever matches apply-*.sh / fix-*.sh, only ever untracked files,
#     and never the owner's real deliverables (.docx, .env, the private audit)
#     which sit gitignored in the same directory.
# ---------------------------------------------------------------------------
SWEEP_GLOBS = ("apply-", "fix-")


def sweep_installers(keep):
    tracked = set(git("ls-files").splitlines())
    cands = []
    for name in os.listdir(REPO):
        if not name.endswith(".sh"):
            continue
        if not name.startswith(SWEEP_GLOBS):
            continue
        if name in tracked:
            continue
        full = os.path.join(REPO, name)
        if os.path.isfile(full):
            cands.append((os.path.getmtime(full), name, os.path.getsize(full)))
    cands.sort(reverse=True)
    keeping, sweeping = cands[:keep], cands[keep:]
    if not sweeping:
        ok("no spent installers to sweep (%d present, keeping %d)" % (len(cands), keep))
        return []
    freed = sum(s for _m, _n, s in sweeping)
    ok("sweeping %d spent installer(s), %.0f MB; keeping the newest %d"
       % (len(sweeping), freed / 1e6, len(keeping)))
    for _m, n, _s in keeping:
        print("       keep " + n)
    return [n for _m, n, _s in sweeping]


# ---------------------------------------------------------------------------
# 5c. Pruning spent weekly reviews. The freddy-weekly-review skill writes one
#     report per run, so the pile rebuilds itself forever; nine had accumulated
#     in the repo root. Owner's rule: anything older than three weeks goes.
#
#     The age test reads the DATE IN THE FILENAME, not mtime, because mtime is
#     reset by any copy or move -- a `cp` into this folder would silently make a
#     four-month-old review look new, and the rule would never fire.
#
#     It always keeps the single newest review regardless of age, so the folder
#     is never empty and the owner never loses his most recent audit to a rule
#     he wrote without computing dates. It only ever matches
#     reference/reviews/weekly-review-YYYY-MM-DD.md, only untracked files, and
#     it runs on every ship with no flag -- that is the point of "automatic".
# ---------------------------------------------------------------------------
REVIEW_DIR = "reference/reviews"
REVIEW_RE = re.compile(r"^weekly-review-(\d{4})-(\d{2})-(\d{2})\.md$")
REVIEW_MAX_AGE_DAYS = 21


def prune_reviews():
    d = os.path.join(REPO, REVIEW_DIR)
    if not os.path.isdir(d):
        return []
    tracked = set(git("ls-files").splitlines())
    cands = []
    for name in os.listdir(d):
        m = REVIEW_RE.match(name)
        if not m:
            continue
        rel = REVIEW_DIR + "/" + name
        if rel in tracked or not os.path.isfile(os.path.join(d, name)):
            continue
        try:
            when = datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            continue
        cands.append((when, rel))
    if not cands:
        return []
    cands.sort(reverse=True)
    today = datetime.date.today()
    # cands[0] is the newest and is kept unconditionally.
    stale = [rel for when, rel in cands[1:]
             if (today - when).days > REVIEW_MAX_AGE_DAYS]
    if not stale:
        ok("weekly reviews: %d present, none past %d days (keeping newest: %s)"
           % (len(cands), REVIEW_MAX_AGE_DAYS, os.path.basename(cands[0][1])))
        return []
    ok("pruning %d weekly review(s) older than %d days; keeping %s"
       % (len(stale), REVIEW_MAX_AGE_DAYS, os.path.basename(cands[0][1])))
    for rel in stale:
        print("       - " + rel)
    return stale


# ---------------------------------------------------------------------------
# 6. Typecheck. THIS IS THE GATE THE OLD BUILDER WAS MISSING and it is the only
#    thing that has ever caught the 0-byte-file incident: esbuild does no
#    typecheck, so `vite build` compiles an empty module happily and it blows up
#    at runtime inside React.lazy. It also runs HERE, in the assistant's
#    sandbox, so a type error is found before the owner ever sees a command.
# ---------------------------------------------------------------------------
def run_typecheck():
    if not os.path.isdir(os.path.join(REPO, "node_modules")):
        print("  warn node_modules missing -- skipping typecheck here; the installer still runs it")
        return
    r = subprocess.run(["npm", "run", "--silent", "typecheck"], cwd=REPO,
                       capture_output=True, text=True)
    if r.returncode != 0:
        out = (r.stdout + r.stderr).strip()
        die("npm run typecheck failed. Baseline is 0 errors.\n\n" + out[-4000:])
    ok("npm run typecheck -- 0 errors")


# ---------------------------------------------------------------------------
# 7. Emit. Everything below runs on the OWNER'S machine.
# ---------------------------------------------------------------------------
def sh_quote(p):
    return "'" + p.replace("'", "'\\''") + "'"


def emit(path, message, del_tracked, del_untracked, skip_typecheck):
    L = []
    a = L.append
    a("#!/usr/bin/env bash")
    a("set -euo pipefail")
    a("cd ~/freddy-fixit")
    a("")
    a("# Freddy Fix It installer")
    a("# " + message)
    a("#")
    a("# This carries NO file contents. Claude already wrote the changes into this")
    a("# folder. All this does is check them and push.")
    a("")
    a('echo "Freddy Fix It -- ' + message.replace('"', "'") + '"')
    a('echo ""')
    a("")

    if del_tracked or del_untracked:
        quoted = " ".join(sh_quote(p) for p in del_tracked)
        a("# --- Removing files that are no longer used -------------------------------")
        a("# If any check below fails, ONLY these paths are put back. Nothing else is")
        a("# reverted: the edits in this folder are the only copy of the change, so a")
        a("# blanket 'git checkout -- .' would destroy work with nothing to redo it from.")
        a("restore_deleted() {")
        a('  echo ""')
        if del_tracked:
            a('  echo "Something failed -- putting the deleted files back..."')
            a("  git reset -q -- " + quoted + " >/dev/null 2>&1 || true")
            a("  git checkout -q -- " + quoted + " >/dev/null 2>&1 || true")
            a('  echo "   Restored. Nothing was committed or pushed."')
        else:
            # Every swept path was untracked, so git has no copy to restore from.
            # Saying "putting the deleted files back" here would be a lie, and a
            # script that lies about what it just did is worse than one that fails.
            a('  echo "A check failed. Nothing was committed or pushed, and your'
              ' code files were NOT changed back."')
            a('  echo "The %d unused file(s) removed above are gone for good --'
              ' they were scratch files git never tracked, so no code was lost."'
              % len(del_untracked))
        a('  echo "Send this whole message back to Claude."')
        a("}")
        a("trap restore_deleted ERR")
        a("")
        for p in del_tracked:
            a('echo "Removing ' + p + '"')
        if del_tracked:
            a("git rm -f --quiet " + quoted)
        if del_untracked:
            a('echo "Removing %d spent/unused file(s) that were never part of the code..."'
              % len(del_untracked))
            # -r, not just -f: a scratch DIRECTORY (preview/, a stray build dir)
            # is exactly the kind of untracked junk this list exists to clear, and
            # `rm -f` on one is an ERROR, not a no-op -- it failed the whole
            # installer on 2026-11-18 *after* deleting the twelve files before it,
            # leaving nothing committed and no way to re-run without regenerating.
            a("rm -rf \\")
            for i, p in enumerate(del_untracked):
                a("  " + sh_quote(p) + ("" if i == len(del_untracked) - 1 else " \\"))
        a("")
    else:
        a("fail_note() {")
        a('  echo ""')
        a('  echo "A check failed. Nothing was committed or pushed, and your files were NOT changed back."')
        a('  echo "Send this whole message back to Claude."')
        a("}")
        a("trap fail_note ERR")
        a("")

    a("# --- Checks ---------------------------------------------------------------")
    a("[ -d node_modules ] || npm install")
    if not skip_typecheck:
        a('echo "Checking for type errors..."')
        a("npm run typecheck")
        a("")
    a('echo "Building the site (this is the real check -- it stops if anything is wrong)..."')
    a("npx vite build")
    a("")
    a("# --- Ship -----------------------------------------------------------------")
    a("trap - ERR")
    a("git add -A")
    a('git commit -m "' + message.replace('"', "'") + '" || true')
    a("git push")
    a('echo ""')
    a('echo "Pushed. Vercel is deploying now. Hard-refresh in about a minute (Cmd+Shift+R)."')
    a("")

    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L))
    os.chmod(path, 0o755)

    r = subprocess.run(["bash", "-n", path], capture_output=True, text=True)
    if r.returncode != 0:
        die("the generated installer is not valid bash:\n" + r.stderr)
    ok("installer syntax valid (bash -n)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--message", required=True, help="commit message / what changed")
    ap.add_argument("--delete", action="append", default=[], help="tracked file to remove (repeatable)")
    ap.add_argument("--delete-untracked", action="append", default=[], help="untracked junk to rm (repeatable)")
    ap.add_argument("--sweep-installers", nargs="?", const=3, type=int, default=None,
                    metavar="KEEP", help="delete spent apply-*.sh / fix-*.sh, keeping the newest KEEP (default 3)")
    ap.add_argument("--allow-behind", action="store_true", help="only for a deliberate revert")
    ap.add_argument("--skip-typecheck", action="store_true", help="escape hatch; say so to the owner")
    ap.add_argument("-o", "--out", default=None)
    a = ap.parse_args()

    out = a.out or os.path.join(REPO, "apply-change.sh")
    if not os.path.isabs(out):
        out = os.path.join(REPO, out)

    print("Preflight")
    check_fresh(a.allow_behind)

    added, removed = changed_files()
    to_delete = list(dict.fromkeys(a.delete + removed))
    untracked_gone = list(a.delete_untracked)
    if a.sweep_installers is not None:
        untracked_gone += sweep_installers(a.sweep_installers)
    untracked_gone += prune_reviews()

    gone = set(to_delete) | set(untracked_gone) | {os.path.relpath(out, REPO)}
    added = [p for p in added if p not in gone]

    if not added and not to_delete and not untracked_gone:
        die("nothing has changed in the working tree. Edit the files first.")

    print("  --   %d file(s) changed, %d to delete, %d untracked to remove"
          % (len(added), len(to_delete), len(untracked_gone)))
    for p in added:
        print("       + " + p)
    for p in to_delete:
        print("       - " + p)
    if untracked_gone:
        print("       - %d untracked file(s): %s%s"
              % (len(untracked_gone), ", ".join(untracked_gone[:4]),
                 " ..." if len(untracked_gone) > 4 else ""))

    check_secrets(added)
    check_invariants(added)
    check_style_guards()
    check_deletions(to_delete)
    if not a.skip_typecheck:
        run_typecheck()

    db = [p for p in added if p.startswith("supabase/")]
    if db:
        print("\n  NOTE  %d supabase file(s) are in this change. The installer commits them\n"
              "        for VERSION CONTROL ONLY -- it does not apply migrations or deploy\n"
              "        edge functions. Do that live via the Supabase MCP, and do not tell\n"
              "        the owner the script applied them." % len(db))

    emit(out, a.message, to_delete, untracked_gone, a.skip_typecheck)

    print("\nWrote " + out)
    print("\nGive the owner exactly this line:\n")
    print("  rm -f ~/freddy-fixit/.git/index.lock && bash ~/freddy-fixit/" + os.path.basename(out))
    print("")


if __name__ == "__main__":
    main()
