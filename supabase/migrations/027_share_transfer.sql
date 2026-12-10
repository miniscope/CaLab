-- CaLab shares: the R2 bucket only holds a share until the lab server has it
-- (donation project only, like 020-026). Idempotent: safe to run again. Apply
-- before deploying the `share` edge function that pulls uploaded shares.
--
-- The lab server (solaris) pulls every finished share, reviewed or not. Once
-- it holds a verified copy the edge function sets backed_up_at and deletes the
-- share's objects from R2. Review is independent of the pull:
--
--   uploading -> uploaded -> approved -> backed_up
--                         \-> rejected                (every copy deleted)
--   any status -> deleted  (every copy deleted)
--
--   * uploaded:  awaiting review. backed_up_at NULL: the files are in R2;
--                set: solaris holds them among its unreviewed shares.
--   * approved:  approved, and solaris has yet to file its copy among the
--                reviewed shares (it pulls first if backed_up_at is NULL).
--   * backed_up: approved and filed among the reviewed shares on solaris.
--
-- objects_purged (023) is true once R2 holds nothing of a share: after the
-- pull, and after the follow-up purge of a deleted / rejected one.
-- backup_removed (022) is false while solaris may hold, or be fetching, a
-- copy of a deleted or rejected share.
--
--   * share_usage_total(): bytes R2 holds, i.e. shares not rejected or
--     deleted that solaris has not pulled yet. The bucket cap bounds it.
--   * share_usage_user() and share_usage_new() keep counting every share not
--     rejected or deleted, wherever its files are: an account's storage and
--     the new accounts' pool bound what solaris receives.

BEGIN;

CREATE OR REPLACE FUNCTION public.share_usage_total()
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(declared_bytes), 0)::bigint FROM public.shares
  WHERE status NOT IN ('rejected', 'deleted') AND backed_up_at IS NULL
$$;

REVOKE ALL ON FUNCTION public.share_usage_total() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_usage_total() TO service_role;

-- The pull looks for finished shares solaris does not hold yet.
CREATE INDEX IF NOT EXISTS idx_shares_pull_pending ON public.shares (uploaded_at)
  WHERE backed_up_at IS NULL AND status IN ('uploaded', 'approved');

COMMIT;
