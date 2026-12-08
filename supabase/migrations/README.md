# This directory is a HISTORY, not a recipe — it cannot rebuild the database

Measured against the live project `kvypmjxbbaaknvddwwai` on 2026-12-08:

| | |
|---|---|
| migrations the live DB records as applied | **324** |
| `.sql` files in this directory | **142** (97 distinct versions) |
| of those, filenames the Supabase CLI will not accept | **67** (8-digit date where it wants 14) |
| live `public` functions appearing in no file here | **27** of 272 |

So **replaying this directory produces a database that is not production** — it would be
missing a quarter of the applied history and 27 functions, with no error to say so. Anything
built on the assumption that it replays (a Supabase preview branch, a local
`supabase db reset`, a "staging" copy) is a confident-looking fake: tests would fail that
production passes, and pass that production fails.

That is not a bug to fix by backfilling. The 182 missing migrations' SQL texts no longer
exist anywhere, and renaming the 67 invalid filenames would rewrite the recorded version
history. **The directory stays exactly as it is: an append-only record of what was done,
useful for reading why a thing is the way it is, and for nothing else.**

## The rebuild path

Two routes. Both end in **the same two-step apply order, which is not optional**: the
schema file first, `supabase/schema/functions.sql` second. Policies and triggers call
functions, Postgres resolves a function body late, so the order that fails is the other one.

**1. `supabase db dump` — authoritative, needs credentials.** A real `pg_dump` catches
things a query cannot (identity sequences and their ownership, comments, default privileges,
realtime publication membership). Needs the project access token and the database password,
so only the owner can run it:

```
npx supabase login
npx supabase link --project-ref kvypmjxbbaaknvddwwai
npx supabase db dump --schema public -f supabase/schema/rebuild.sql
```

**2. `supabase/schema/rebuild-query.sql` — no credentials, read-only.** One query, run
through the Supabase MCP (`execute_sql`); its single text column **is** the file. Write that
value verbatim to `supabase/schema/rebuild.sql`. Covers extensions, sequences, tables,
constraints (primary/unique before foreign keys), indexes, RLS, policies, triggers, table
grants and cron jobs, with storage policies and auth/storage triggers emitted commented-out
because they need privileges a normal migration does not hold.

**Verify either one the same way — `select md5(rebuild)` from the query against `md5sum` of
the file.** A baseline you believe is correct is worth nothing; the whole point of the file
is that it executes on a day the database is gone and cannot be consulted.

## Two traps, both already paid for

**`supabase/schema/tables.sql` is NOT a rebuild file**, whatever its `.sql` extension
suggests. Its tables, constraints, policies, cron jobs and views are rendered as `--`
comments — it can *show* what production runs and cannot *apply* it. Its header says so.

**A constraint-backed index must never be emitted alongside its constraint.** 73 of the 171
`public` indexes back a primary key, unique or foreign key constraint, and the constraint
creates its own index — so emitting both raises `relation already exists` partway through and
leaves a half-built schema. `tables.sql` emits all 171 `indexdef`s, which is the second
reason it could never be applied. `rebuild-query.sql` excludes them with a `not exists`
against `pg_constraint`; **removing that clause silently reintroduces the fault.**

## Live inventory (2026-12-08)

62 tables · 272 functions · 84 `public` policies (+22 on `storage`) · 171 indexes
(73 constraint-backed) · 16 cron jobs · 5 sequences · 7 extensions · 0 enums, domains, views
or materialized views.
