-- RLS policy test matrix.
--
-- Boots every migration in supabase/migrations/ against a Postgres instance
-- seeded by preamble.sql, then asserts the owner/non-owner/anon/admin matrix
-- for:
--   - catune_submissions, cadecon_submissions  (INSERT, DELETE)
--   - catune_submissions_public,
--     cadecon_submissions_public               (SELECT only; writes denied)
--   - analytics_sessions, analytics_events     (INSERT, UPDATE, SELECT)
--   - field_options                            (INSERT as anon — denied)
--   - cala_donations                           (SELECT, INSERT, UPDATE, DELETE)
--   - labs, lab_members, shares                (SELECT, INSERT, UPDATE, DELETE)
--
-- Failures RAISE EXCEPTION; a clean run ends with the final NOTICE. The
-- scripts/test-rls.sh runner grep's stderr for EXCEPTION to set exit code.
--
-- Test identity switching: each test block uses
--   SET LOCAL ROLE authenticated;
--   SET LOCAL "request.jwt.claims" = '{"sub":"<uuid>","role":"authenticated"}'
-- which drives auth.uid() via the preamble shim, so RLS policies evaluate
-- against the right user id.

BEGIN;

-- ── Fixtures ───────────────────────────────────────────────────────────────

INSERT INTO auth.users (id, email, raw_app_meta_data, is_anonymous) VALUES
  ('11111111-1111-1111-1111-111111111111', 'alice@test', '{}', false),
  ('22222222-2222-2222-2222-222222222222', 'bob@test',   '{}', false),
  ('33333333-3333-3333-3333-333333333333', 'admin@test', '{"role":"admin"}', false),
  ('44444444-4444-4444-4444-444444444444', 'anon@test',  '{}', true);

-- Service-role seed: alice creates a catune submission that bob will try to
-- delete, and both bob and alice seed their own rows for DELETE tests.
INSERT INTO catune_submissions (
  user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
  ar2_g1, ar2_g2, indicator, species, brain_region,
  dataset_hash, app_version
) VALUES
  ('11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
   0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-alice', 'test'),
  ('22222222-2222-2222-2222-222222222222', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
   0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-bob', 'test');

INSERT INTO cadecon_submissions (
  user_id, tau_rise, tau_decay, t_peak, fwhm, ar2_g1, ar2_g2,
  max_firing_rate, sampling_rate, num_subsets, target_coverage,
  max_iterations, convergence_tol, num_iterations, converged,
  indicator, species, brain_region, dataset_hash, app_version
) VALUES
  ('11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.9, -0.1,
   300, 30, 4, 0.25, 20, 0.01, 10, true,
   'GCaMP6f', 'mouse', 'V1', 'hash-alice', 'test'),
  ('22222222-2222-2222-2222-222222222222', 0.05, 0.4, 0.1, 0.3, 0.9, -0.1,
   300, 30, 4, 0.25, 20, 0.01, 10, true,
   'GCaMP6f', 'mouse', 'V1', 'hash-bob', 'test');

-- One session per real user so the event-insert test has something to query
-- against via the cross-check subquery in policy 008.
INSERT INTO analytics_sessions (id, anonymous_id, user_id, is_anonymous, app_name, app_version) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'anon-alice',
   '11111111-1111-1111-1111-111111111111', false, 'catune', 'test'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'anon-bob',
   '22222222-2222-2222-2222-222222222222', false, 'catune', 'test');

-- ── Helpers ────────────────────────────────────────────────────────────────

-- assert_denied runs `sql` and requires it to fail with exactly
-- `expected_state`. Any other outcome fails the suite:
--   * success                      -> "EXPECTED DENY BUT PASSED"
--   * a different SQLSTATE         -> "WRONG SQLSTATE" (so a typo'd column or
--                                     table name can no longer masquerade as
--                                     a successful denial)
-- Common states:
--   42501 insufficient_privilege  (missing GRANT *and* RLS WITH CHECK failure)
--   23514 check_violation         (CHECK constraint)
--   42703 undefined_column        (column intentionally absent from a view)
CREATE OR REPLACE FUNCTION assert_denied(
  sql TEXT,
  label TEXT,
  expected_state TEXT DEFAULT '42501'
)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected_state THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'WRONG SQLSTATE (%): expected %, got % (%)',
      label, expected_state, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'EXPECTED DENY BUT PASSED: %', label;
END
$$;

CREATE OR REPLACE FUNCTION assert_allowed(sql TEXT, label TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'EXPECTED ALLOW BUT FAILED (%): %', label, SQLERRM;
END
$$;

CREATE OR REPLACE FUNCTION assert_row_count(sql TEXT, expected INTEGER, label TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  actual INTEGER;
BEGIN
  EXECUTE sql INTO actual;
  IF actual <> expected THEN
    RAISE EXCEPTION 'ROW-COUNT MISMATCH (%): expected %, got %', label, expected, actual;
  END IF;
END
$$;

COMMIT;

-- ── catune_submissions: owner INSERT allowed ───────────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-alice-own', 'test'
  )
  $sql$,
  'catune own INSERT'
);
ROLLBACK;

-- ── catune_submissions: INSERT with a foreign user_id denied ───────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_denied(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-foreign', 'test'
  )
  $sql$,
  'catune INSERT forging foreign user_id'
);
ROLLBACK;

-- ── submissions: anonymous-auth users cannot submit (012) ─────────────────

-- signInAnonymously() users carry the `authenticated` role plus an
-- `is_anonymous: true` claim. They must not be able to post submissions even
-- for their own user_id.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated","is_anonymous":true}';
SELECT assert_denied(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '44444444-4444-4444-4444-444444444444', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-anon', 'test'
  )
  $sql$,
  'catune INSERT by anonymous-auth user denied'
);
SELECT assert_denied(
  $sql$
  INSERT INTO cadecon_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, ar2_g1, ar2_g2,
    max_firing_rate, sampling_rate, num_subsets, target_coverage,
    max_iterations, convergence_tol, num_iterations, converged,
    indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '44444444-4444-4444-4444-444444444444', 0.05, 0.4, 0.1, 0.3, 0.9, -0.1,
    300, 30, 4, 0.25, 20, 0.01, 10, true,
    'GCaMP6f', 'mouse', 'V1', 'hash-anon', 'test'
  )
  $sql$,
  'cadecon INSERT by anonymous-auth user denied'
);
ROLLBACK;

-- A real user whose JWT carries is_anonymous=false explicitly (what Supabase
-- issues after magic-link sign-in) can still submit to both tables.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated","is_anonymous":false}';
SELECT assert_allowed(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-alice-real', 'test'
  )
  $sql$,
  'catune INSERT by real user (is_anonymous=false)'
);
SELECT assert_allowed(
  $sql$
  INSERT INTO cadecon_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, ar2_g1, ar2_g2,
    max_firing_rate, sampling_rate, num_subsets, target_coverage,
    max_iterations, convergence_tol, num_iterations, converged,
    indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.9, -0.1,
    300, 30, 4, 0.25, 20, 0.01, 10, true,
    'GCaMP6f', 'mouse', 'V1', 'hash-alice-real', 'test'
  )
  $sql$,
  'cadecon INSERT by real user (is_anonymous=false)'
);
ROLLBACK;

-- ── catune_submissions: cross-user DELETE denied ───────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- Bob tries to delete Alice's row. DELETE policy uses auth.uid() = user_id,
-- so RLS filters the candidate rows to zero → query succeeds with 0 rows
-- affected. Assert no rows were deleted.
DELETE FROM catune_submissions WHERE dataset_hash = 'hash-alice';
-- Verify under a privileged identity: as of migration 010, bob can no longer
-- SELECT alice's row (reads are owner-or-admin only), so the existence check
-- must run with RLS bypassed or it would read 0 for the wrong reason.
RESET ROLE;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  1,
  'catune cross-user DELETE must not remove row'
);
ROLLBACK;

-- ── catune_submissions: admin DELETE allowed ───────────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
DELETE FROM catune_submissions WHERE dataset_hash = 'hash-alice';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  0,
  'catune admin DELETE removes row'
);
ROLLBACK;

-- ── cadecon_submissions: owner DELETE allowed ──────────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
DELETE FROM cadecon_submissions WHERE dataset_hash = 'hash-alice';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cadecon_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  0,
  'cadecon own DELETE removes row'
);
ROLLBACK;

-- ── cadecon_submissions: cross-user DELETE filtered ────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
DELETE FROM cadecon_submissions WHERE dataset_hash = 'hash-alice';
-- See note above: bob cannot read alice's row post-010, so verify privileged.
RESET ROLE;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cadecon_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  1,
  'cadecon cross-user DELETE must not remove row'
);
ROLLBACK;

-- ── submission PII lockdown (migration 010) ────────────────────────────────

-- anon cannot read the base submission tables at all (no rows leak).
BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions$sql$,
  0,
  'catune base table: anon SELECT returns 0 rows'
);
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cadecon_submissions$sql$,
  0,
  'cadecon base table: anon SELECT returns 0 rows'
);
ROLLBACK;

-- A non-owner authenticated user cannot read another user's base-table rows.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  0,
  'catune base table: non-owner SELECT cannot see foreign row'
);
ROLLBACK;

-- The owner can still read their own base-table row (needed for insert-return).
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions WHERE dataset_hash = 'hash-alice'$sql$,
  1,
  'catune base table: owner SELECT sees own row'
);
ROLLBACK;

-- Community browsing still works: anon reads all rows through the public view.
BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM catune_submissions_public WHERE dataset_hash = 'hash-alice'$sql$,
  1,
  'catune public view: anon can browse submissions'
);
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cadecon_submissions_public WHERE dataset_hash = 'hash-alice'$sql$,
  1,
  'cadecon public view: anon can browse submissions'
);
ROLLBACK;

-- The public view must NOT expose the PII columns. Selecting them errors with
-- undefined_column (42703).
BEGIN;
SET LOCAL ROLE anon;
SELECT assert_denied(
  $sql$SELECT orcid FROM catune_submissions_public LIMIT 1$sql$,
  'catune public view omits orcid',
  '42703'
);
SELECT assert_denied(
  $sql$SELECT lab_name FROM catune_submissions_public LIMIT 1$sql$,
  'catune public view omits lab_name',
  '42703'
);
SELECT assert_denied(
  $sql$SELECT notes FROM cadecon_submissions_public LIMIT 1$sql$,
  'cadecon public view omits notes',
  '42703'
);
ROLLBACK;

-- ── public views are read-only (migration 011) ────────────────────────────

-- The *_public views run as their owner (security_invoker = false), so RLS on
-- the base tables does NOT apply to writes routed through them, and as
-- single-table projections Postgres treats them as auto-updatable. The only
-- thing preventing an anon-key holder from inserting forged rows or
-- rewriting/deleting every submission through a view is the privilege layer:
-- 011 revokes everything except SELECT. Every write must fail with 42501, for
-- both anon and an authenticated non-owner.
BEGIN;
DO $$
DECLARE
  who TEXT;
BEGIN
  FOREACH who IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM set_config(
      'request.jwt.claims',
      CASE who
        WHEN 'anon' THEN ''
        ELSE '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}'
      END,
      true
    );
    EXECUTE format('SET LOCAL ROLE %I', who);

    PERFORM assert_denied(
      $sql$
      INSERT INTO catune_submissions_public (
        user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
        ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
      ) VALUES (
        '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
        0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-via-view', 'test'
      )
      $sql$,
      who || ': catune_submissions_public INSERT denied'
    );
    PERFORM assert_denied(
      $sql$UPDATE catune_submissions_public SET species = 'pwned' WHERE dataset_hash = 'hash-alice'$sql$,
      who || ': catune_submissions_public UPDATE denied'
    );
    PERFORM assert_denied(
      $sql$DELETE FROM catune_submissions_public WHERE dataset_hash = 'hash-alice'$sql$,
      who || ': catune_submissions_public DELETE denied'
    );

    PERFORM assert_denied(
      $sql$
      INSERT INTO cadecon_submissions_public (
        user_id, tau_rise, tau_decay, t_peak, fwhm, max_firing_rate, sampling_rate,
        num_subsets, target_coverage, max_iterations, convergence_tol,
        num_iterations, converged, indicator, species, brain_region,
        dataset_hash, app_version
      ) VALUES (
        '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 300, 30,
        4, 0.25, 20, 0.01, 10, true, 'GCaMP6f', 'mouse', 'V1',
        'hash-via-view', 'test'
      )
      $sql$,
      who || ': cadecon_submissions_public INSERT denied'
    );
    PERFORM assert_denied(
      $sql$UPDATE cadecon_submissions_public SET species = 'pwned' WHERE dataset_hash = 'hash-alice'$sql$,
      who || ': cadecon_submissions_public UPDATE denied'
    );
    PERFORM assert_denied(
      $sql$DELETE FROM cadecon_submissions_public WHERE dataset_hash = 'hash-alice'$sql$,
      who || ': cadecon_submissions_public DELETE denied'
    );

    RESET ROLE;
  END LOOP;
END
$$;

-- Belt-and-braces: the privilege catalogue must show SELECT as the only grant
-- anon/authenticated/PUBLIC hold on the views.
SELECT assert_row_count(
  $sql$
  SELECT COUNT(*)::int FROM information_schema.role_table_grants
  WHERE table_name IN ('catune_submissions_public', 'cadecon_submissions_public')
    AND grantee IN ('anon', 'authenticated', 'PUBLIC')
    AND privilege_type <> 'SELECT'
  $sql$,
  0,
  'public views grant nothing but SELECT to anon/authenticated/PUBLIC'
);
ROLLBACK;

-- ── analytics_sessions: anon INSERT denied ─────────────────────────────────

BEGIN;
SET LOCAL ROLE anon;
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('leak', '11111111-1111-1111-1111-111111111111', false, 'catune')
  $sql$,
  'analytics_sessions anon INSERT denied'
);
ROLLBACK;

-- ── analytics_sessions: direct INSERT denied even for own user_id (013) ───

-- Sessions are created only by the geo-session edge function (service_role),
-- so clients cannot choose country_code / region / is_anonymous / created_at.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name, country_code)
  VALUES ('anon-alice-2', '11111111-1111-1111-1111-111111111111', false, 'catune', 'XX')
  $sql$,
  'analytics_sessions direct own INSERT denied'
);
ROLLBACK;

-- Same for an anonymous-auth visitor (the common case in production).
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated","is_anonymous":true}';
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('anon-visitor', '44444444-4444-4444-4444-444444444444', true, 'catune')
  $sql$,
  'analytics_sessions direct INSERT by anonymous-auth user denied'
);
ROLLBACK;

-- service_role (edge function) can still create sessions.
BEGIN;
SET LOCAL ROLE service_role;
SELECT assert_allowed(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name, country_code)
  VALUES ('edge-fn', '44444444-4444-4444-4444-444444444444', true, 'catune', 'US')
  $sql$,
  'analytics_sessions service_role INSERT allowed'
);
ROLLBACK;

-- ── analytics_sessions: app_name validated by slug, not by list (015) ─────

-- A new app's sessions are accepted without a migration; malformed names are
-- still rejected by the CHECK.
BEGIN;
SET LOCAL ROLE service_role;
SELECT assert_allowed(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('new-app', '44444444-4444-4444-4444-444444444444', true, 'caview')
  $sql$,
  'analytics_sessions INSERT for an unlisted app slug allowed'
);
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('bad-case', '44444444-4444-4444-4444-444444444444', true, 'CaTune')
  $sql$,
  'analytics_sessions INSERT with uppercase app_name denied',
  '23514'
);
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('bad-space', '44444444-4444-4444-4444-444444444444', true, 'ca tune')
  $sql$,
  'analytics_sessions INSERT with non-slug app_name denied',
  '23514'
);
ROLLBACK;

-- ── analytics_sessions: column-scoped UPDATE of own row (013) ─────────────

-- ended_at / duration_seconds are the only client-writable columns.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  UPDATE analytics_sessions SET ended_at = now(), duration_seconds = 60
  WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  $sql$,
  'analytics_sessions own UPDATE of ended_at/duration_seconds'
);
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM analytics_sessions
      WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        AND ended_at IS NOT NULL AND duration_seconds = 60$sql$,
  1,
  'analytics_sessions own UPDATE lands'
);
ROLLBACK;

-- Every other column is denied at the privilege layer, even on own rows.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  $sql$UPDATE analytics_sessions SET country_code = 'XX' WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$sql$,
  'analytics_sessions own UPDATE of country_code denied'
);
SELECT assert_denied(
  $sql$UPDATE analytics_sessions SET is_anonymous = true WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$sql$,
  'analytics_sessions own UPDATE of is_anonymous denied'
);
SELECT assert_denied(
  $sql$UPDATE analytics_sessions SET user_id = '22222222-2222-2222-2222-222222222222' WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$sql$,
  'analytics_sessions own UPDATE of user_id denied'
);
ROLLBACK;

-- ── analytics_sessions: INSERT forging foreign user_id denied ─────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_sessions (anonymous_id, user_id, is_anonymous, app_name)
  VALUES ('forged', '11111111-1111-1111-1111-111111111111', false, 'catune')
  $sql$,
  'analytics_sessions INSERT forging foreign user_id'
);
ROLLBACK;

-- ── analytics_sessions: cross-user UPDATE filtered to zero rows ────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- Bob tries to mark Alice's session as ended. RLS filters out Alice's row
-- during USING, so the UPDATE affects 0 rows even though the session_id
-- reference is valid.
UPDATE analytics_sessions
  SET ended_at = now(), duration_seconds = 10
  WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM analytics_sessions
      WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        AND ended_at IS NOT NULL$sql$,
  0,
  'analytics_sessions cross-user UPDATE must not land'
);
ROLLBACK;

-- ── analytics_events: INSERT referencing a foreign session_id denied ──────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_events (session_id, event_name, event_data)
  VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported', '{}')
  $sql$,
  'analytics_events INSERT into foreign session denied'
);
ROLLBACK;

-- ── analytics_events: INSERT into own session allowed ─────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  INSERT INTO analytics_events (session_id, event_name, event_data)
  VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported', '{}')
  $sql$,
  'analytics_events INSERT into own session'
);
ROLLBACK;

-- ── analytics_sessions: non-admin SELECT returns only own rows ────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM analytics_sessions$sql$,
  1,
  'analytics_sessions SELECT returns only own row for non-admin'
);
ROLLBACK;

-- ── analytics_sessions: admin SELECT sees everything ──────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM analytics_sessions$sql$,
  2,
  'analytics_sessions admin SELECT sees every row'
);
ROLLBACK;

-- ── field_options: anon INSERT denied ─────────────────────────────────────

BEGIN;
SET LOCAL ROLE anon;
SELECT assert_denied(
  $sql$INSERT INTO field_options (field_name, value) VALUES ('indicator', 'injected')$sql$,
  'field_options anon INSERT denied'
);
ROLLBACK;

-- ── field_options: public SELECT allowed ──────────────────────────────────

BEGIN;
SET LOCAL ROLE anon;
SELECT assert_allowed(
  $sql$SELECT * FROM field_options LIMIT 1$sql$,
  'field_options public SELECT'
);
ROLLBACK;

-- ── analytics_events data-size CHECK ──────────────────────────────────────

-- event_data capped at 4KB. Insert a 5KB blob as the session owner so the
-- RLS policy passes but the CHECK constraint rejects.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  format(
    $fmt$
    INSERT INTO analytics_events (session_id, event_name, event_data)
    VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported',
            jsonb_build_object('blob', %L))
    $fmt$,
    repeat('x', 5000)
  ),
  'analytics_events event_data > 4KB denied',
  '23514'
);
ROLLBACK;

-- ── analytics_sessions duration CHECK ─────────────────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- Sessions are only created by the edge function (013), so exercise the CHECK
-- through the one column-scoped UPDATE path clients still have.
SELECT assert_denied(
  $sql$
  UPDATE analytics_sessions SET duration_seconds = 100000
  WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  $sql$,
  'analytics_sessions duration > 86400 denied',
  '23514'
);
ROLLBACK;

-- ── catune tau bounds (post-009 tightening) ───────────────────────────────

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.8, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-tau-oob', 'test'
  )
  $sql$,
  'catune tau_rise > 0.5 denied',
  '23514'
);
ROLLBACK;

-- ── analytics_events: per-session cap (013) ───────────────────────────────

-- Seed 500 events (the cap) as the privileged test owner, then the owner's
-- next insert must be rejected with program_limit_exceeded (54000).
BEGIN;
INSERT INTO analytics_events (session_id, event_name, event_data)
SELECT 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported', '{}'
FROM generate_series(1, 499);
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  INSERT INTO analytics_events (session_id, event_name, event_data)
  VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported', '{}')
  $sql$,
  'analytics_events 500th event in a session allowed'
);
SELECT assert_denied(
  $sql$
  INSERT INTO analytics_events (session_id, event_name, event_data)
  VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'file_imported', '{}')
  $sql$,
  'analytics_events 501st event in a session denied',
  '54000'
);
-- Other sessions are unaffected by alice's cap.
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  INSERT INTO analytics_events (session_id, event_name, event_data)
  VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'file_imported', '{}')
  $sql$,
  'analytics_events cap is per session'
);
ROLLBACK;

-- ── submission payload validation (014) ───────────────────────────────────

-- A realistic, fully populated row must still pass every new constraint.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_allowed(
  $sql$
  INSERT INTO catune_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
    ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version,
    lab_name, orcid, virus_construct, time_since_injection_days, notes,
    num_cells, recording_length_s, fps, microscope_type, imaging_depth_um,
    cell_type, extra_metadata
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
    0.9, -0.1, 'GCaMP6f', 'mouse', 'thalamus — ventral posteromedial (VPM)',
    repeat('a', 64), '2.7.2',
    'Some Lab', '0000-0002-1825-009X', 'AAV1.Syn.GCaMP6f.WPRE.SV40', 21, 'ok',
    120, 600, 30, 'miniscope', 150, 'pyramidal', '{"demo_preset":"gcamp6f"}'
  )
  $sql$,
  'catune fully populated valid row'
);
SELECT assert_allowed(
  $sql$
  INSERT INTO cadecon_submissions (
    user_id, tau_rise, tau_decay, t_peak, fwhm, beta, ar2_g1, ar2_g2,
    max_firing_rate, sampling_rate, num_subsets, target_coverage,
    max_iterations, convergence_tol, median_alpha, median_pve, mean_event_rate,
    num_iterations, converged, indicator, species, brain_region,
    dataset_hash, app_version, orcid
  ) VALUES (
    '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 1.2, 0.9, -0.1,
    300, 30, 4, 0.25, 20, 0.005, 3.5, -0.2, 0.8, 12, true,
    'GCaMP6f', 'mouse', 'V1', 'hash-valid', 'test',
    'https://orcid.org/0000-0002-1825-0097'
  )
  $sql$,
  'cadecon fully populated valid row (URL-form ORCID, negative PVE)'
);
ROLLBACK;

-- Each rejection below is a CHECK violation (23514). The template row is the
-- known-good fixture with exactly one field corrupted.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
CREATE FUNCTION pg_temp.catune_insert(col TEXT, val TEXT) RETURNS TEXT
LANGUAGE sql AS $fn$
  SELECT format(
    $q$INSERT INTO catune_submissions (
      user_id, tau_rise, tau_decay, t_peak, fwhm, lambda, sampling_rate,
      ar2_g1, ar2_g2, indicator, species, brain_region, dataset_hash, app_version, %I
    ) VALUES (
      '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.01, 30,
      0.9, -0.1, 'GCaMP6f', 'mouse', 'V1', 'hash-bad', 'test', %s
    )$q$, col, val)
$fn$;
SELECT assert_denied(pg_temp.catune_insert('notes', quote_literal(repeat('x', 2001))),
  'catune notes > 2000 chars denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('microscope_type', quote_literal(repeat('x', 129))),
  'catune microscope_type > 128 chars denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('fps', $v$'NaN'$v$),
  'catune fps NaN denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('recording_length_s', $v$'Infinity'$v$),
  'catune recording_length_s Infinity denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('imaging_depth_um', $v$'-Infinity'$v$),
  'catune imaging_depth_um -Infinity denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('num_cells', '-1'),
  'catune negative num_cells denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('time_since_injection_days', '-5'),
  'catune negative time_since_injection_days denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('orcid', quote_literal('not-an-orcid')),
  'catune malformed orcid denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('orcid', quote_literal('0000-0002-1825-009')),
  'catune truncated orcid denied', '23514');
SELECT assert_denied(
  pg_temp.catune_insert('extra_metadata',
    format('jsonb_build_object(%L, %L)', 'blob', repeat('x', 5000))),
  'catune extra_metadata > 4KB denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('extra_metadata', $v$'[1,2,3]'$v$),
  'catune extra_metadata non-object denied', '23514');
SELECT assert_denied(pg_temp.catune_insert('quality_score', $v$'NaN'$v$),
  'catune quality_score NaN denied', '23514');
ROLLBACK;

-- lambda / sampling_rate now match the client's HARD_LIMITS. Both are part of
-- the template row, so corrupt them with UPDATE on alice's own fixture row
-- (owner has no UPDATE policy, so do it as the privileged test owner).
BEGIN;
SELECT assert_denied(
  $sql$UPDATE catune_submissions SET lambda = 0 WHERE dataset_hash = 'hash-alice'$sql$,
  'catune lambda below 1e-6 denied', '23514');
SELECT assert_denied(
  $sql$UPDATE catune_submissions SET sampling_rate = 0.5 WHERE dataset_hash = 'hash-alice'$sql$,
  'catune sampling_rate below 1 Hz denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cadecon_submissions SET median_alpha = 'NaN' WHERE dataset_hash = 'hash-alice'$sql$,
  'cadecon median_alpha NaN denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cadecon_submissions SET median_pve = 1.5 WHERE dataset_hash = 'hash-alice'$sql$,
  'cadecon median_pve > 1 denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cadecon_submissions SET num_subsets = 0 WHERE dataset_hash = 'hash-alice'$sql$,
  'cadecon num_subsets 0 denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cadecon_submissions SET lab_name = repeat('x', 257) WHERE dataset_hash = 'hash-alice'$sql$,
  'cadecon lab_name > 256 chars denied', '23514');
ROLLBACK;

-- ── cadecon max_firing_rate replaces upsample_factor (016) ────────────────
-- Decision: max_firing_rate is required (NOT NULL), finite, > 0 and <= 10000;
-- upsample_factor no longer exists.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- rate_cols / rate_vals: the column list and value list for the rate params.
CREATE FUNCTION pg_temp.cadecon_rate_insert(rate_cols TEXT, rate_vals TEXT) RETURNS TEXT
LANGUAGE sql AS $fn$
  SELECT format(
    $q$INSERT INTO cadecon_submissions (
      user_id, tau_rise, tau_decay, t_peak, fwhm, ar2_g1, ar2_g2,
      %s, sampling_rate, num_subsets, target_coverage,
      max_iterations, convergence_tol, num_iterations, converged,
      indicator, species, brain_region, dataset_hash, app_version
    ) VALUES (
      '11111111-1111-1111-1111-111111111111', 0.05, 0.4, 0.1, 0.3, 0.9, -0.1,
      %s, 30, 4, 0.25, 20, 0.01, 10, true,
      'GCaMP6f', 'mouse', 'V1', 'hash-rate', 'test'
    )$q$, rate_cols, rate_vals)
$fn$;
SELECT assert_allowed(pg_temp.cadecon_rate_insert('max_firing_rate', '300'),
  'cadecon valid max_firing_rate row (new client)');
SELECT assert_allowed(pg_temp.cadecon_rate_insert('max_firing_rate', '10000'),
  'cadecon max_firing_rate at upper bound');
SELECT assert_allowed(pg_temp.cadecon_rate_insert('max_firing_rate', '0.5'),
  'cadecon fractional max_firing_rate allowed (double precision)');
-- Missing max_firing_rate (beta is a harmless stand-in column so the INSERT
-- stays well-formed): NOT NULL violation.
SELECT assert_denied(pg_temp.cadecon_rate_insert('beta', 'NULL'),
  'cadecon missing max_firing_rate denied', '23502');
SELECT assert_denied(pg_temp.cadecon_rate_insert('upsample_factor', '10'),
  'cadecon old-style upsample_factor column no longer exists', '42703');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', 'NULL'),
  'cadecon NULL max_firing_rate denied', '23502');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', '0'),
  'cadecon max_firing_rate 0 denied', '23514');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', '-5'),
  'cadecon negative max_firing_rate denied', '23514');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', '10000.5'),
  'cadecon max_firing_rate > 10000 denied', '23514');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', $v$'NaN'$v$),
  'cadecon max_firing_rate NaN denied', '23514');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', $v$'Infinity'$v$),
  'cadecon max_firing_rate Infinity denied', '23514');
SELECT assert_denied(pg_temp.cadecon_rate_insert('max_firing_rate', $v$'-Infinity'$v$),
  'cadecon max_firing_rate -Infinity denied', '23514');
ROLLBACK;

-- The public view exposes max_firing_rate and no upsample_factor column.
BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cadecon_submissions_public WHERE dataset_hash = 'hash-alice' AND max_firing_rate = 300$sql$,
  1,
  'cadecon public view: max_firing_rate readable by anon');
SELECT assert_denied(
  $sql$SELECT upsample_factor FROM cadecon_submissions_public LIMIT 1$sql$,
  'cadecon public view no longer has upsample_factor', '42703');
SELECT assert_denied(
  $sql$SELECT orcid FROM cadecon_submissions_public LIMIT 1$sql$,
  'cadecon public view still omits orcid', '42703');
ROLLBACK;

-- Public views remain SELECT-only after the 016 view replacement.
DO $$
DECLARE
  extra INTEGER;
BEGIN
  SELECT COUNT(*) INTO extra
  FROM information_schema.role_table_grants
  WHERE table_name = 'cadecon_submissions_public'
    AND grantee IN ('anon', 'authenticated', 'PUBLIC')
    AND privilege_type <> 'SELECT';
  IF extra <> 0 THEN
    RAISE EXCEPTION 'cadecon_submissions_public has % non-SELECT grants after 016', extra;
  END IF;
END
$$;

-- ── cala_donations (020) ─────────────────────────────────────────────────
-- Rows are written only by the `donation` edge function (service_role). API
-- roles may read their own rows (admin: all), never INSERT/DELETE, and only an
-- admin may UPDATE in_benchmark / benchmark_note.

BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO cala_donations (
  id, user_id, status, indicator, species, brain_region, scope, fps, width, height,
  n_frames, bytes_per_pixel, cala_version, license, rights_attested,
  protocol_attested, contact_ok, declared_bytes, n_chunks, files
) VALUES
  ('d0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111',
   'uploaded', 'GCaMP6f', 'mouse', 'CA1', 'UCLA v4', 30, 600, 600, 1000, 1, 'test',
   'cc-by-4.0', true, true, true, 1000, 1,
   '[{"name":"frames-0000.calaraw.gz","bytes":1000}]'),
  ('d0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222',
   'uploading', 'GCaMP6f', 'mouse', 'CA1', 'UCLA v4', 30, 600, 600, 1000, 1, 'test',
   'cc-by-4.0', true, true, false, 1000, 1,
   '[{"name":"frames-0000.calaraw.gz","bytes":1000}]');
COMMIT;

-- SELECT: owner sees only their own row.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations$sql$, 1,
  'cala_donations alice sees exactly one row');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$, 1,
  'cala_donations alice sees her own donation');
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$, 0,
  'cala_donations bob cannot see alice''s donation');
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations$sql$, 2,
  'cala_donations admin sees every donation');
ROLLBACK;

BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations$sql$, 0,
  'cala_donations anon sees nothing');
SELECT assert_denied(
  $sql$INSERT INTO cala_donations (
    user_id, indicator, species, brain_region, scope, fps, width, height, n_frames,
    bytes_per_pixel, cala_version, license, rights_attested, protocol_attested,
    contact_ok, declared_bytes, n_chunks, files
  ) VALUES ('11111111-1111-1111-1111-111111111111', 'x', 'x', 'x', 'x', 30, 10, 10, 1,
    1, 'test', 'cc-by-4.0', true, true, true, 1, 1, '[]')$sql$,
  'cala_donations anon INSERT denied');
ROLLBACK;

-- INSERT / DELETE: denied even for the owner; status not client-writable.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  $sql$INSERT INTO cala_donations (
    user_id, indicator, species, brain_region, scope, fps, width, height, n_frames,
    bytes_per_pixel, cala_version, license, rights_attested, protocol_attested,
    contact_ok, declared_bytes, n_chunks, files
  ) VALUES ('11111111-1111-1111-1111-111111111111', 'x', 'x', 'x', 'x', 30, 10, 10, 1,
    1, 'test', 'cc-by-4.0', true, true, true, 1, 1,
    '[{"name":"frames-0000.calaraw.gz","bytes":1}]')$sql$,
  'cala_donations owner INSERT denied');
SELECT assert_denied(
  $sql$DELETE FROM cala_donations WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations owner DELETE denied');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET status = 'approved' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations owner UPDATE of status denied');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET declared_bytes = 1 WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations owner UPDATE of declared_bytes denied');
SELECT assert_denied(
  $sql$SELECT public.cala_donations_open_bytes()$sql$,
  'cala_donations_open_bytes() not callable by authenticated');
ROLLBACK;

-- Non-admin UPDATE of the benchmark flag: column grant exists, but the row
-- policy filters every row, so nothing lands (not even on the owner's row).
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
UPDATE cala_donations SET in_benchmark = true WHERE id = 'd0000000-0000-0000-0000-00000000000a';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations
      WHERE id = 'd0000000-0000-0000-0000-00000000000a' AND in_benchmark$sql$, 0,
  'cala_donations owner (non-admin) UPDATE of in_benchmark must not land');
ROLLBACK;

-- Admin: may set in_benchmark / benchmark_note, still not status.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
SELECT assert_allowed(
  $sql$UPDATE cala_donations SET in_benchmark = true, benchmark_note = 'pilot set'
      WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations admin UPDATE of in_benchmark');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations
      WHERE id = 'd0000000-0000-0000-0000-00000000000a' AND in_benchmark
        AND benchmark_note = 'pilot set'$sql$, 1,
  'cala_donations admin UPDATE of in_benchmark lands');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET status = 'ingested' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations admin UPDATE of status denied');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET benchmark_note = repeat('x', 501) WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations benchmark_note > 500 chars denied', '23514');
ROLLBACK;

-- CHECKs (as the service role, the only writer).
BEGIN;
SET LOCAL ROLE service_role;
SELECT assert_denied(
  $sql$UPDATE cala_donations SET fps = 'NaN' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations fps NaN denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET depth_um = 'Infinity' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations depth_um Infinity denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET status = 'pending' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations unknown status denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET rights_attested = false WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations rights_attested false denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET bytes_per_pixel = 3 WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations bytes_per_pixel 3 denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET files = '{}' WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations files non-array denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET notes = repeat('x', 1001) WHERE id = 'd0000000-0000-0000-0000-00000000000a'$sql$,
  'cala_donations notes > 1000 chars denied', '23514');
SELECT assert_row_count(
  $sql$SELECT public.cala_donations_open_bytes()::int$sql$, 2000,
  'cala_donations_open_bytes sums uploading + uploaded');
ROLLBACK;

-- ── cala_donations public sharing (021) ──────────────────────────────────
-- Rows from the 020 block default to sharing = 'lab'. A public, published row
-- appears in cala_donations_public (anon may read it); nothing else does.

BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO cala_donations (
  id, user_id, status, indicator, species, brain_region, scope, fps, width, height,
  n_frames, bytes_per_pixel, cala_version, license, rights_attested,
  protocol_attested, contact_ok, declared_bytes, n_chunks, files,
  sharing, subject_id, subject_sex, subject_age, session_date,
  credit_name, credit_lab, dandi_path, published_at
) VALUES
  ('d0000000-0000-0000-0000-00000000000c', '11111111-1111-1111-1111-111111111111',
   'published', 'GCaMP8m', 'mouse', 'M1', 'UCLA v4', 20, 600, 600, 1000, 1, 'test',
   'cc-by-4.0', true, true, true, 1000, 1,
   '[{"name":"frames-0000.calaraw.gz","bytes":1000}]',
   'public', 'm7', 'F', 'P90D', '2026-11-01',
   'A. Donor', 'Some Lab', 'sub-some-lab-m7/sub-some-lab-m7_ses-20261101-d0000000_ophys.nwb',
   '2026-11-20T00:00:00Z'),
  ('d0000000-0000-0000-0000-00000000000d', '11111111-1111-1111-1111-111111111111',
   'ingested', 'GCaMP8m', 'mouse', 'M1', 'UCLA v4', 20, 600, 600, 1000, 1, 'test',
   'lab-use-only', true, true, true, 1000, 1,
   '[{"name":"frames-0000.calaraw.gz","bytes":1000}]',
   'lab', 'm8', 'M', 'P12W', '2026-11-02',
   'A. Donor', 'Some Lab', NULL, NULL);
COMMIT;

BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations_public$sql$, 1,
  'cala_donations_public anon sees exactly the published public row');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations_public
      WHERE id = 'd0000000-0000-0000-0000-00000000000c' AND credit_lab = 'Some Lab'$sql$, 1,
  'cala_donations_public shows the credit of a public donation');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM cala_donations$sql$, 0,
  'cala_donations base table still hidden from anon');
SELECT assert_denied(
  $sql$SELECT user_id FROM cala_donations_public$sql$,
  'cala_donations_public has no user_id column', '42703');
SELECT assert_denied(
  $sql$SELECT notes FROM cala_donations_public$sql$,
  'cala_donations_public has no notes column', '42703');
SELECT assert_denied(
  $sql$DELETE FROM cala_donations_public$sql$,
  'cala_donations_public is read-only for anon');
ROLLBACK;

-- CHECKs of 021 (service role, the only writer).
BEGIN;
SET LOCAL ROLE service_role;
SELECT assert_denied(
  $sql$UPDATE cala_donations SET sharing = 'friends' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations unknown sharing denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET sharing = 'public' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations public sharing with lab-use-only license denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET subject_id = 'mouse 7' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations subject_id with a space denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET subject_sex = 'X' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations subject_sex X denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET subject_age = 'P' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations empty age duration denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET subject_age = '90 days' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations non-ISO age denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET session_date = '1989-12-31' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations session_date before 1990 denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET dandi_path = '../etc/passwd' WHERE id = 'd0000000-0000-0000-0000-00000000000c'$sql$,
  'cala_donations bad dandi_path denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET status = 'published' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations published lab row denied', '23514');
SELECT assert_denied(
  $sql$UPDATE cala_donations SET dandi_path = NULL WHERE id = 'd0000000-0000-0000-0000-00000000000c'$sql$,
  'cala_donations published row without dandi_path denied', '23514');
SELECT assert_allowed(
  $sql$UPDATE cala_donations SET subject_age = 'P1Y2M' WHERE id = 'd0000000-0000-0000-0000-00000000000d'$sql$,
  'cala_donations combined ISO age allowed');
ROLLBACK;

-- ── labs, lab_members, shares (022) ──────────────────────────────────────
-- Rows are written only by the `share` edge function (service_role). A user
-- reads their own shares, their labs' shares, their labs and co-members; an
-- admin reads everything; nobody writes through the API.
--
-- Fixture: lab 1 = alice (manager) + bob (member); lab 2 = carol (manager).
-- Shares: s1 alice personal, s2 bob in lab 1, s5 alice in lab 1,
--         s3 carol in lab 2, s4 carol personal.

INSERT INTO auth.users (id, email, raw_app_meta_data, is_anonymous) VALUES
  ('55555555-5555-5555-5555-555555555555', 'carol@test', '{}', false);

BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO labs (id, name, pi, institution, created_by) VALUES
  ('1a000000-0000-0000-0000-000000000001', 'Lab one', 'PI One', 'Uni', '11111111-1111-1111-1111-111111111111'),
  ('1a000000-0000-0000-0000-000000000002', 'Lab two', NULL, NULL, '55555555-5555-5555-5555-555555555555');
INSERT INTO lab_members (lab_id, user_id, email, role) VALUES
  ('1a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'alice@test', 'manager'),
  ('1a000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'bob@test', 'member'),
  ('1a000000-0000-0000-0000-000000000002', '55555555-5555-5555-5555-555555555555', 'carol@test', 'manager');
INSERT INTO shares (
  id, user_id, lab_id, app, kinds, title, files, declared_bytes,
  rights_attested, protocol_attested, contact_ok, status
) VALUES
  ('5a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', NULL,
   'cala', '{raw-imaging}', 's1', '[{"name":"a.avi","bytes":100,"sha256":"x","kind":"raw-imaging"}]',
   100, true, true, false, 'uploaded'),
  ('5a000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222',
   '1a000000-0000-0000-0000-000000000001',
   'cabana', '{behavior,traces}', 's2', '[{"name":"b.csv","bytes":200,"sha256":"x","kind":"behavior"}]',
   200, true, true, true, 'approved'),
  ('5a000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111',
   '1a000000-0000-0000-0000-000000000001',
   'general', '{other}', 's5', '[{"name":"c.txt","bytes":50,"sha256":"x","kind":"other"}]',
   50, true, true, true, 'rejected'),
  ('5a000000-0000-0000-0000-000000000003', '55555555-5555-5555-5555-555555555555',
   '1a000000-0000-0000-0000-000000000002',
   'cala', '{raw-imaging}', 's3', '[{"name":"d.avi","bytes":400,"sha256":"x","kind":"raw-imaging"}]',
   400, true, true, true, 'uploading'),
  ('5a000000-0000-0000-0000-000000000004', '55555555-5555-5555-5555-555555555555', NULL,
   'catune', '{results}', 's4', '[{"name":"e.zip","bytes":800,"sha256":"x","kind":"results"}]',
   800, true, true, true, 'deleted');
COMMIT;

-- alice: her personal share and both lab-1 shares (incl. bob's), lab 1 only.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares$sql$, 3,
  'shares alice sees her own and her lab''s shares');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares WHERE id = '5a000000-0000-0000-0000-000000000002'$sql$, 1,
  'shares alice (co-member) sees bob''s lab share');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares WHERE lab_id = '1a000000-0000-0000-0000-000000000002' OR user_id = '55555555-5555-5555-5555-555555555555'$sql$, 0,
  'shares alice cannot see another lab''s or another user''s personal shares');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM labs$sql$, 1,
  'labs alice sees only her lab');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM lab_members$sql$, 2,
  'lab_members alice sees her co-members only');
ROLLBACK;

-- bob (member, not manager): his share and alice's lab share, not her personal one.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares$sql$, 2,
  'shares bob sees his own and his lab''s shares');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$, 0,
  'shares bob cannot see alice''s personal share');
ROLLBACK;

-- carol: only lab 2 and her own shares.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"55555555-5555-5555-5555-555555555555","role":"authenticated"}';
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares$sql$, 2,
  'shares carol sees only her own shares');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM labs WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$, 0,
  'labs carol cannot see lab 1');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM lab_members WHERE lab_id = '1a000000-0000-0000-0000-000000000001'$sql$, 0,
  'lab_members carol cannot see lab 1 members');
ROLLBACK;

-- admin: everything.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM shares$sql$, 5, 'shares admin sees every share');
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM labs$sql$, 2, 'labs admin sees every lab');
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM lab_members$sql$, 3, 'lab_members admin sees every member');
ROLLBACK;

-- anon: nothing, and no writes.
BEGIN;
SET LOCAL ROLE anon;
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM shares$sql$, 0, 'shares anon sees nothing');
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM labs$sql$, 0, 'labs anon sees nothing');
SELECT assert_row_count($sql$SELECT COUNT(*)::int FROM lab_members$sql$, 0, 'lab_members anon sees nothing');
SELECT assert_denied(
  $sql$INSERT INTO labs (name) VALUES ('x')$sql$,
  'labs anon INSERT denied');
SELECT assert_denied(
  $sql$INSERT INTO lab_members (lab_id, user_id, role) VALUES
    ('1a000000-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', 'manager')$sql$,
  'lab_members anon INSERT denied');
SELECT assert_denied(
  $sql$INSERT INTO shares (user_id, app, kinds, title, files, declared_bytes, rights_attested,
    protocol_attested, contact_ok) VALUES ('11111111-1111-1111-1111-111111111111', 'cala',
    '{other}', 'x', '[{}]', 1, true, true, true)$sql$,
  'shares anon INSERT denied');
SELECT assert_denied(
  $sql$DELETE FROM shares$sql$,
  'shares anon DELETE denied');
ROLLBACK;

-- authenticated (even the owner / manager): no INSERT, UPDATE or DELETE.
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
SELECT assert_denied(
  $sql$INSERT INTO shares (user_id, app, kinds, title, files, declared_bytes, rights_attested,
    protocol_attested, contact_ok) VALUES ('11111111-1111-1111-1111-111111111111', 'cala',
    '{other}', 'x', '[{}]', 1, true, true, true)$sql$,
  'shares owner INSERT denied');
SELECT assert_denied(
  $sql$UPDATE shares SET status = 'approved' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares owner UPDATE of status denied');
SELECT assert_denied(
  $sql$UPDATE shares SET declared_bytes = 1 WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares owner UPDATE of declared_bytes denied');
SELECT assert_denied(
  $sql$DELETE FROM shares WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares owner DELETE denied');
SELECT assert_denied(
  $sql$INSERT INTO labs (name) VALUES ('my lab')$sql$,
  'labs authenticated INSERT denied');
SELECT assert_denied(
  $sql$UPDATE labs SET limit_bytes = 999999999999 WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$,
  'labs manager UPDATE of limit_bytes denied');
SELECT assert_denied(
  $sql$DELETE FROM labs WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$,
  'labs manager DELETE denied');
SELECT assert_denied(
  $sql$INSERT INTO lab_members (lab_id, user_id, role) VALUES
    ('1a000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'member')$sql$,
  'lab_members self-join INSERT denied');
SELECT assert_denied(
  $sql$UPDATE lab_members SET role = 'manager' WHERE user_id = '22222222-2222-2222-2222-222222222222'$sql$,
  'lab_members UPDATE of role denied');
SELECT assert_denied(
  $sql$DELETE FROM lab_members WHERE user_id = '22222222-2222-2222-2222-222222222222'$sql$,
  'lab_members DELETE denied');
SELECT assert_denied(
  $sql$SELECT public.user_id_by_email('bob@test')$sql$,
  'user_id_by_email() not callable by authenticated');
SELECT assert_denied(
  $sql$SELECT public.share_usage('1a000000-0000-0000-0000-000000000001')$sql$,
  'share_usage() not callable by authenticated');
SELECT assert_denied(
  $sql$SELECT public.share_usage_total()$sql$,
  'share_usage_total() not callable by authenticated');
SELECT assert_denied(
  $sql$SELECT public.share_lab_create('x', NULL, NULL, '11111111-1111-1111-1111-111111111111', NULL)$sql$,
  'share_lab_create() not callable by authenticated');
SELECT assert_denied(
  $sql$SELECT public.share_upload_claim('5a000000-0000-0000-0000-000000000003', 'd.avi', 'u')$sql$,
  'share_upload_claim() not callable by authenticated');
ROLLBACK;

-- Admin reads everything but writes nothing either (the edge function does).
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated","app_metadata":{"role":"admin"}}';
SELECT assert_denied(
  $sql$UPDATE shares SET status = 'approved' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares admin UPDATE denied');
SELECT assert_denied(
  $sql$UPDATE labs SET limit_bytes = 1 WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$,
  'labs admin UPDATE denied');
ROLLBACK;

-- Helpers (service role) and CHECKs.
BEGIN;
SET LOCAL ROLE service_role;
SELECT assert_row_count(
  $sql$SELECT public.share_usage('1a000000-0000-0000-0000-000000000001')::int$sql$, 200,
  'share_usage counts a lab''s shares, not rejected ones');
SELECT assert_row_count(
  $sql$SELECT public.share_usage_user('11111111-1111-1111-1111-111111111111')::int$sql$, 100,
  'share_usage_user counts personal shares only');
SELECT assert_row_count(
  $sql$SELECT public.share_usage_total()::int$sql$, 700,
  'share_usage_total skips rejected and deleted');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.user_id_by_email(' BOB@test ') AS id) x
      WHERE id = '22222222-2222-2222-2222-222222222222'$sql$, 1,
  'user_id_by_email finds a user case-insensitively');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.user_id_by_email('anon@test') AS id) x WHERE id IS NULL$sql$, 1,
  'user_id_by_email ignores anonymous users');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_upload_claim('5a000000-0000-0000-0000-000000000003', 'd.avi', 'up-1') AS id) x WHERE id = 'up-1'$sql$, 1,
  'share_upload_claim records the first upload id');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_upload_claim('5a000000-0000-0000-0000-000000000003', 'd.avi', 'up-2') AS id) x WHERE id = 'up-1'$sql$, 1,
  'share_upload_claim keeps the recorded upload id');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_upload_claim('5a000000-0000-0000-0000-000000000001', 'a.avi', 'up-3') AS id) x WHERE id IS NULL$sql$, 1,
  'share_upload_claim refuses a share that is not uploading');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_upload_release('5a000000-0000-0000-0000-000000000003', 'd.avi', 'up-2') AS ok) x WHERE NOT ok$sql$, 1,
  'share_upload_release ignores a different upload id');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_upload_release('5a000000-0000-0000-0000-000000000003', 'd.avi', 'up-1') AS ok) x WHERE ok$sql$, 1,
  'share_upload_release forgets the recorded upload id');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM shares WHERE id = '5a000000-0000-0000-0000-000000000003' AND uploads = '{}'::jsonb$sql$, 1,
  'share_upload_release leaves no entry');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_lab_remove_member('1a000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') AS r) x WHERE r = 'last_manager'$sql$, 1,
  'share_lab_remove_member keeps the last manager');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_lab_remove_member('1a000000-0000-0000-0000-000000000001', '55555555-5555-5555-5555-555555555555') AS r) x WHERE r = 'not_member'$sql$, 1,
  'share_lab_remove_member reports a non-member');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM (SELECT public.share_lab_remove_member('1a000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222') AS r) x WHERE r = 'ok'$sql$, 1,
  'share_lab_remove_member removes a member');
SELECT assert_row_count(
  $sql$SELECT COUNT(*)::int FROM lab_members l
      JOIN (SELECT public.share_lab_create('New lab', NULL, NULL, '22222222-2222-2222-2222-222222222222', 'bob@test') AS id) x
        ON l.lab_id = x.id AND l.role = 'manager'$sql$, 1,
  'share_lab_create makes the creator manager');
SELECT assert_denied(
  $sql$UPDATE shares SET status = 'published' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares unknown status denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET app = 'imagej' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares unknown app denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET kinds = '{video}' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares unknown kind denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET kinds = '{}' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares empty kinds denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET title = '  ' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares blank title denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET notes = repeat('x', 4001) WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares notes > 4000 chars denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET meta = '[1]' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares non-object meta denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET meta = jsonb_build_object('x', repeat('y', 30000)) WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares oversized meta denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET files = '[]' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares empty files denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET declared_bytes = 0 WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares zero declared_bytes denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET rights_attested = false WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares rights_attested false denied', '23514');
SELECT assert_denied(
  $sql$UPDATE shares SET uploads = '[]' WHERE id = '5a000000-0000-0000-0000-000000000001'$sql$,
  'shares non-object uploads denied', '23514');
SELECT assert_denied(
  $sql$UPDATE labs SET name = '' WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$,
  'labs empty name denied', '23514');
SELECT assert_denied(
  $sql$UPDATE labs SET limit_bytes = -1 WHERE id = '1a000000-0000-0000-0000-000000000001'$sql$,
  'labs negative limit denied', '23514');
SELECT assert_denied(
  $sql$UPDATE lab_members SET role = 'owner' WHERE user_id = '11111111-1111-1111-1111-111111111111'$sql$,
  'lab_members unknown role denied', '23514');
ROLLBACK;

DO $$ BEGIN RAISE NOTICE 'ALL RLS ASSERTIONS PASSED'; END $$;
