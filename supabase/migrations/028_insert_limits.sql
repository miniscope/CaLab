-- Insert limits on the tables clients write in the community project:
-- analytics_sessions, analytics_events, catune_submissions and
-- cadecon_submissions. Idempotent: safe to run again. The order relative to
-- deploying the `geo-session` edge function does not matter. Run 019 again
-- afterwards: it reports this migration as `028_insert_limits`.
--
-- Anyone can get an anonymous-auth token with the public anon key, and anyone
-- with an email address can sign in, so these limits are what bounds the rows
-- one identity can add.
--
--   * analytics_sessions: a shape or range CHECK on every column the
--     geo-session edge function fills from the request. The function applies
--     the same rules (its *_PATTERN constants) and
--     packages/community/src/analytics.ts sends only values that fit; keep the
--     three in sync.
--   * analytics_sessions: one user_id starts at most 200 sessions in any 24
--     hours. The trigger binds every role, the service role included: the edge
--     function is the only writer and inserts with it. A user_id is one
--     browser profile (anonymous auth) or one account, and a page load is one
--     session.
--   * analytics_events: the 500 events of a session (013) hold under parallel
--     inserts and for one statement of many rows.
--   * catune_submissions, cadecon_submissions: one user_id holds at most 500
--     rows per table, at most 50 of them created in the last 24 hours. Every
--     role is bound, admins included (no code inserts submissions for other
--     users). Deleting a submission frees its place.
--   * catune_submissions, cadecon_submissions, analytics_events: a row
--     inserted by a role that row level security applies to (anon,
--     authenticated) gets created_at = now() and, on the submission tables, a
--     generated id, whatever the request gave. Roles that bypass row level
--     security (service role, the SQL editor) keep the values they give.
--
-- The caps count under a transaction-level advisory lock and read with a new
-- snapshot per row, so they are exact for READ COMMITTED transactions
-- (PostgREST's and the edge function's level): a second transaction waits for
-- the first to commit and then sees its rows, and each row of one statement
-- sees the rows before it. To change a cap, edit its constant and run the
-- function's CREATE OR REPLACE again.
--
-- Locks: every statement here is a catalog change apart from one index build,
-- which blocks writes to analytics_sessions while it runs. lock_timeout makes
-- the migration give up, changing nothing, instead of queueing behind a long
-- query with every later query queued behind it; run it again in that case.
--
-- The CHECK constraints are added NOT VALID, so rows that exist are not
-- checked and cannot fail the migration; inserts and updates are checked from
-- then on. Postgres checks the whole row on UPDATE, so the heartbeat of a
-- session that is open while this runs and breaks a CHECK is refused (the
-- client ignores it; values the apps send all pass). To check the existing
-- rows as well (reads and writes continue meanwhile), per constraint:
--   ALTER TABLE analytics_sessions VALIDATE CONSTRAINT <name>;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ── analytics_sessions: index for the sessions-per-day count ────────────────

-- Built before the ALTER TABLEs below, so their exclusive lock is held only
-- for catalog changes.
CREATE INDEX IF NOT EXISTS idx_sessions_user_created
  ON public.analytics_sessions (user_id, created_at);

-- ── analytics_sessions: column shapes ───────────────────────────────────────

-- Adds the constraint only when no constraint of that name exists, so a
-- second run never un-validates a validated one.
CREATE OR REPLACE FUNCTION pg_temp.add_check_not_valid(tbl regclass, cname TEXT, expr TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = tbl AND conname = cname
  ) THEN
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (%s) NOT VALID', tbl, cname, expr);
  END IF;
END
$$;

-- NULL passes a CHECK, so the optional columns stay optional. The client
-- sends: a UUID (36 characters), the release tag or 'dev', one of five browser
-- family names, a host name (at most 253 characters by DNS; brackets and
-- colons for an IP literal) and the screen size in CSS pixels.
DO $$
BEGIN
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_anonymous_id_shape_check',
    $c$anonymous_id ~ '^[A-Za-z0-9_-]{1,64}$'$c$);
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_app_version_shape_check',
    $c$app_version ~ '^[A-Za-z0-9._+/-]{1,64}$'$c$);
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_country_code_shape_check',
    $c$country_code ~ '^[A-Z]{2}$'$c$);
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_region_length_check',
    'length(region) BETWEEN 1 AND 64');
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_user_agent_family_shape_check',
    $c$user_agent_family ~ '^[A-Za-z][A-Za-z0-9 ._-]{0,31}$'$c$);
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_referrer_domain_shape_check',
    $c$referrer_domain ~ '^[][A-Za-z0-9._:-]{1,253}$'$c$);
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_screen_width_bounds_check',
    'screen_width BETWEEN 0 AND 65535');
  PERFORM pg_temp.add_check_not_valid('public.analytics_sessions',
    'analytics_sessions_screen_height_bounds_check',
    'screen_height BETWEEN 0 AND 65535');
END
$$;

-- ── analytics_sessions: sessions per user per day ───────────────────────────

-- Refuses a session when its user_id already has max_per_day sessions created
-- in the last 24 hours. A row without a user_id is not counted: only
-- privileged roles can insert one.
CREATE OR REPLACE FUNCTION public.analytics_sessions_enforce_user_day_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
-- SECURITY DEFINER so the count sees every session of the user whatever role
-- inserts.
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  max_per_day CONSTANT INTEGER := 200;
  recent INTEGER;
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- One insert at a time per user: the count sees every earlier one.
  PERFORM pg_advisory_xact_lock(28001, hashtext(NEW.user_id::text));

  SELECT count(*) INTO recent
  FROM (
    SELECT 1 FROM public.analytics_sessions
    WHERE user_id = NEW.user_id AND created_at > now() - interval '24 hours'
    LIMIT max_per_day
  ) capped;

  IF recent >= max_per_day THEN
    RAISE EXCEPTION 'user % exceeded % analytics sessions in 24 hours', NEW.user_id, max_per_day
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.analytics_sessions_enforce_user_day_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS analytics_sessions_user_day_cap ON public.analytics_sessions;
CREATE TRIGGER analytics_sessions_user_day_cap
  BEFORE INSERT ON public.analytics_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.analytics_sessions_enforce_user_day_cap();

-- ── analytics_events: events per session ────────────────────────────────────

-- Refuses an event when its session already has max_events events.
CREATE OR REPLACE FUNCTION public.analytics_events_enforce_session_cap()
RETURNS TRIGGER
LANGUAGE plpgsql
-- SECURITY DEFINER so the count sees every event row: non-admin callers have
-- no SELECT policy on analytics_events and would otherwise always count 0.
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  max_events CONSTANT INTEGER := 500;
  existing INTEGER;
BEGIN
  -- One insert at a time per session: the count sees every earlier one. The
  -- key is a hash of the session id folded into 1024 values, so a statement
  -- holds at most 1024 of these locks however many sessions it names (the
  -- shared lock table is finite); sessions that share a value wait for each
  -- other for the length of one insert.
  PERFORM pg_advisory_xact_lock(28002, hashtext(NEW.session_id::text) & 1023);

  SELECT count(*) INTO existing
  FROM (
    SELECT 1 FROM public.analytics_events
    WHERE session_id = NEW.session_id
    LIMIT max_events
  ) capped;

  IF existing >= max_events THEN
    RAISE EXCEPTION 'analytics session % exceeded % events', NEW.session_id, max_events
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.analytics_events_enforce_session_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS analytics_events_session_cap ON public.analytics_events;
CREATE TRIGGER analytics_events_session_cap
  BEFORE INSERT ON public.analytics_events
  FOR EACH ROW
  EXECUTE FUNCTION public.analytics_events_enforce_session_cap();

-- ── submissions: rows per user ──────────────────────────────────────────────

-- Refuses a submission when its user_id already holds max_total rows in the
-- trigger's table, or max_per_day rows created there in the last 24 hours.
-- The message reaches the user as written (the apps show it after "Submit
-- failed: ").
CREATE OR REPLACE FUNCTION public.submissions_enforce_user_caps()
RETURNS TRIGGER
LANGUAGE plpgsql
-- SECURITY DEFINER so the counts do not depend on the caller's SELECT policy.
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  max_per_day CONSTANT INTEGER := 50;
  max_total CONSTANT INTEGER := 500;
  held INTEGER;
BEGIN
  -- One insert at a time per user and table: the counts see every earlier one.
  PERFORM pg_advisory_xact_lock(28003, hashtext(TG_TABLE_NAME || ':' || NEW.user_id::text));

  EXECUTE format(
    'SELECT count(*) FROM (SELECT 1 FROM %I.%I WHERE user_id = $1 LIMIT $2) capped',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO held USING NEW.user_id, max_total;
  IF held >= max_total THEN
    RAISE EXCEPTION
      'Submission limit reached: an account can hold at most % submissions here. Delete older submissions to add more.',
      max_total
      USING ERRCODE = 'program_limit_exceeded';
  END IF;

  EXECUTE format(
    'SELECT count(*) FROM (SELECT 1 FROM %I.%I
       WHERE user_id = $1 AND created_at > now() - interval ''24 hours'' LIMIT $2) capped',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO held USING NEW.user_id, max_per_day;
  IF held >= max_per_day THEN
    RAISE EXCEPTION
      'Daily submission limit reached: an account can add at most % submissions in 24 hours. Try again later.',
      max_per_day
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.submissions_enforce_user_caps() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS catune_submissions_user_caps ON public.catune_submissions;
CREATE TRIGGER catune_submissions_user_caps
  BEFORE INSERT ON public.catune_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.submissions_enforce_user_caps();

DROP TRIGGER IF EXISTS cadecon_submissions_user_caps ON public.cadecon_submissions;
CREATE TRIGGER cadecon_submissions_user_caps
  BEFORE INSERT ON public.cadecon_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.submissions_enforce_user_caps();

-- ── server-set created_at and id ────────────────────────────────────────────

-- Both functions run as the inserting role (no SECURITY DEFINER), so
-- current_user is that role. A role is a client when it neither is a superuser
-- nor bypasses row level security; a role added later is a client until it is
-- given one of the two.

-- created_at = now() on a client's row.
CREATE OR REPLACE FUNCTION public.force_server_created_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT coalesce(
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false
  ) THEN
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END
$$;

-- created_at = now() and a generated id on a client's row.
CREATE OR REPLACE FUNCTION public.force_server_id_and_created_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT coalesce(
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false
  ) THEN
    NEW.id := gen_random_uuid();
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.force_server_created_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.force_server_id_and_created_at() FROM PUBLIC, anon, authenticated;

-- analytics_events.id is GENERATED ALWAYS: a client cannot set it.
DROP TRIGGER IF EXISTS analytics_events_server_created_at ON public.analytics_events;
CREATE TRIGGER analytics_events_server_created_at
  BEFORE INSERT ON public.analytics_events
  FOR EACH ROW
  EXECUTE FUNCTION public.force_server_created_at();

DROP TRIGGER IF EXISTS catune_submissions_server_fields ON public.catune_submissions;
CREATE TRIGGER catune_submissions_server_fields
  BEFORE INSERT ON public.catune_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.force_server_id_and_created_at();

DROP TRIGGER IF EXISTS cadecon_submissions_server_fields ON public.cadecon_submissions;
CREATE TRIGGER cadecon_submissions_server_fields
  BEFORE INSERT ON public.cadecon_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.force_server_id_and_created_at();

COMMIT;
