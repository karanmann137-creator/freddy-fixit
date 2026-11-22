-- ============================================================================
-- Document expiry dates: the parsed date the verification markers have been
-- waiting for since 2026-08-16.
--
-- `20260816120000_verification_markers.sql` wrote this down as a FUTURE TRAP
-- in its own header, in these words: "once insurance_expiry_date is a real
-- parsed date, insurance_on_file MUST also test `expiry > now()`. Showing
-- 'insurance on file' for a policy that lapsed in March is worse than showing
-- nothing at all, because the client relies on it." Until today there was no
-- such date anywhere in the schema -- `contractors.insurance_expiry` is TEXT
-- typed by the contractor into an onboarding box, which is a claim, not a
-- reading -- so the marker meant precisely "a file exists in that slot".
--
-- `review-contractor` v14 now transcribes the date printed on the document and
-- writes it here. These two columns are its only output into the relational
-- world; everything else it learns stays in `review_result` for the admin.
--
-- WHY A `date`, NOT A `timestamptz`. A certificate names a day, not an instant,
-- and this platform's standing rule is that a timestamptz renders six to seven
-- hours out in a UTC session. A day compared with `current_date` has no such
-- failure mode.
--
-- WHY NO CERTIFICATION OR ID COLUMN. Nothing in SQL asks those questions. A
-- Red Seal ticket does not expire at all, and no surface reads an ID's expiry.
-- A column with no reader is surface added ahead of use.
-- ============================================================================

alter table public.contractors
  add column if not exists insurance_expiry_date date,
  add column if not exists wcb_issued_date date;

comment on column public.contractors.insurance_expiry_date is
  'Expiry date TRANSCRIBED by review-contractor from the uploaded certificate of insurance. NULL = never read, which is not the same as "no expiry" -- it leaves insurance_on_file showing, exactly as before this column existed. Distinct from insurance_expiry (text), which is what the contractor typed at onboarding.';

comment on column public.contractors.wcb_issued_date is
  'Issue date transcribed from the WCB clearance letter. Clearance letters are point-in-time, so this is an AGE, not an expiry: review-contractor flags one older than 90 days to the admin. Deliberately NOT tested by wcb_on_file -- see that marker below.';


-- ----------------------------------------------------------------------------
-- The two client-facing markers.
--
-- `create or replace`, NOT drop + create: the return shape is unchanged, and a
-- drop would reset proacl to the defaults and silently re-grant what this
-- project has been bitten by twice. The live ACL on both is
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- and replace preserves it, so no grant block follows. Verified by reading
-- pg_proc.proacl before and after, never by reading this file.
--
-- NULL IS "WE DON'T KNOW", AND IT KEEPS THE MARKER. This is the one judgement
-- in the migration. Twenty-five contractors have no transcribed date today, so
-- a strict `expiry_date >= current_date` would blank the insurance marker for
-- every one of them the moment this applied -- a silent, platform-wide
-- regression dressed up as a safety fix, and exactly the "tightening a read is
-- the dangerous direction" case. The marker is therefore withdrawn only when we
-- positively know the policy has lapsed. It never newly hides a marker on no
-- information, and it closes the trap for every document read from here on.
--
-- `wcb_on_file` is left alone ON PURPOSE. A clearance letter has an issue date
-- and no expiry, so there is no date at which it becomes false; hiding the
-- marker at 90 days would hide it for essentially every contractor forever,
-- because nobody re-uploads a WCB letter unprompted. The staleness goes to the
-- admin, who can ask for a fresh one. A marker that disappears on its own and
-- cannot be restored by the person it describes is a marker nobody trusts.
-- ----------------------------------------------------------------------------

create or replace function public.get_contractor_directory()
returns table(
  id uuid, first_name text, last_name text, specialties text[],
  service_area text[], years_of_experience integer, availability jsonb,
  photo_url text, rating numeric, total_jobs integer, rating_price numeric,
  rating_experience numeric, rating_result numeric, rating_count integer,
  google_reviews_url text, company_name text, price_grade text,
  price_ratio numeric, price_sample_count integer,
  id_verified boolean, insurance_on_file boolean, wcb_on_file boolean
)
language sql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  select p.id, p.first_name, p.last_name,
         c.specialties, c.service_area, c.years_of_experience,
         c.availability, c.photo_url, c.rating, c.total_jobs,
         c.rating_price, c.rating_experience, c.rating_result,
         c.rating_count, c.google_reviews_url, c.company_name,
         g.grade, g.ratio, g.sample_count,
         coalesce(c.stripe_payouts_enabled, false),
         coalesce(nullif(c.doc_urls->>'insurance', ''), '') <> ''
           and (c.insurance_expiry_date is null or c.insurance_expiry_date >= current_date),
         coalesce(nullif(c.doc_urls->>'wcb', ''), '') <> ''
  from public.contractors c
  join public.profiles p on p.id = c.id
  left join lateral public.contractor_price_grade(c.id) g on true
  where c.status = 'active';
$function$;

create or replace function public.get_contractor_profile(p_id uuid)
returns table(
  id uuid, first_name text, last_name text, specialties text[],
  service_area text[], years_of_experience integer, availability jsonb,
  photo_url text, rating numeric, total_jobs integer, rating_price numeric,
  rating_experience numeric, rating_result numeric, rating_count integer,
  google_reviews_url text, company_name text,
  id_verified boolean, insurance_on_file boolean, wcb_on_file boolean
)
language sql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  select p.id, p.first_name, p.last_name,
         c.specialties, c.service_area, c.years_of_experience,
         c.availability, c.photo_url, c.rating, c.total_jobs,
         c.rating_price, c.rating_experience, c.rating_result,
         c.rating_count, c.google_reviews_url, c.company_name,
         coalesce(c.stripe_payouts_enabled, false),
         coalesce(nullif(c.doc_urls->>'insurance', ''), '') <> ''
           and (c.insurance_expiry_date is null or c.insurance_expiry_date >= current_date),
         coalesce(nullif(c.doc_urls->>'wcb', ''), '') <> ''
  from public.contractors c
  join public.profiles p on p.id = c.id
  where c.id = p_id
    and (c.status = 'active' or public.is_admin());
$function$;

-- WHAT THIS STILL DOES NOT EXPOSE: neither RPC returns a date. The markers stay
-- three booleans, so a lapsed policy is reported by the marker going quiet, not
-- by publishing a contractor's renewal date to anonymous visitors.
