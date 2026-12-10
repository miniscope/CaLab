-- CaLab shares: a smaller quota for new accounts (donation project only, like
-- 020-025). Idempotent: safe to run again. Apply before deploying the `share`
-- edge function that passes the p_new_* limits.
--
-- Anyone can sign in, so a script could make accounts and fill the bucket.
-- An account is *approved* once the CaLab team has approved one of its shares
-- (it owns a share with status approved or backed_up); until then it is *new*:
--
--   * share_user_approved(): whether an account is approved.
--   * share_usage_new(): bytes held by the shares of all new accounts together
--     (an admin's shares too, until one of them is approved).
--   * share_create(): for a new account the open-shares limit is
--     p_new_max_open, the storage limit p_new_user_limit, and all new accounts
--     together may hold p_new_pool bytes. Without p_new_user_limit (NULL: the
--     caller is an admin, or an edge function that does not know the tier)
--     every account gets the full limits.
--
-- share_create() also returns the bytes held after the insert (`total`, and
-- `new_total` for a new account), which the edge function compares with its
-- alert thresholds. The limits come from the edge function's env.
--
-- Service role only, like the other share helpers.

BEGIN;

CREATE OR REPLACE FUNCTION public.share_user_approved(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shares
    WHERE user_id = p_user_id AND status IN ('approved', 'backed_up')
  )
$$;

-- Bytes held by the shares (not rejected or deleted) of accounts that are not
-- approved.
CREATE OR REPLACE FUNCTION public.share_usage_new()
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(s.declared_bytes), 0)::bigint FROM public.shares s
  WHERE s.status NOT IN ('rejected', 'deleted')
    AND NOT EXISTS (
      SELECT 1 FROM public.shares a
      WHERE a.user_id = s.user_id AND a.status IN ('approved', 'backed_up')
    )
$$;

-- The 023 / 024 signature: replaced by the one below (same name, more arguments).
DROP FUNCTION IF EXISTS public.share_create(JSONB, INTEGER, BIGINT, BIGINT, INTEGER);

-- Insert a share (p_row: the columns the edge function writes, as JSON) if
-- every limit allows it. Returns
--   {"id": <uuid>, "tier": t, "total": b, "new_total": b | null}
-- or the refusal (each with "tier": "new" | "approved"):
--   {"reason": "open",   "open": n}   n shares uploading / uploaded >= the open limit
--   {"reason": "daily",  "count": n}  n shares created in 24 h >= p_max_per_day
--   {"reason": "user",   "used": b}   used + declared > the storage limit
--   {"reason": "global", "used": b}   all shares + declared > p_global_cap
--   {"reason": "pool",   "used": b}   new accounts' shares + declared > p_new_pool
-- The open and storage limits are p_new_max_open and p_new_user_limit for a
-- new account (never above p_max_open and p_user_limit), else p_max_open and
-- p_user_limit. Usage counts every share not rejected or deleted.
CREATE OR REPLACE FUNCTION public.share_create(
  p_row JSONB,
  p_max_open INTEGER,
  p_user_limit BIGINT,
  p_global_cap BIGINT,
  p_max_per_day INTEGER,
  p_new_max_open INTEGER DEFAULT NULL,
  p_new_user_limit BIGINT DEFAULT NULL,
  p_new_pool BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.shares;
  is_new BOOLEAN;
  tier TEXT;
  max_open INTEGER;
  user_limit BIGINT;
  n_open INTEGER;
  n_today INTEGER;
  used BIGINT;
  total BIGINT;
  new_total BIGINT;
  new_id UUID;
BEGIN
  r := jsonb_populate_record(NULL::public.shares, p_row);
  IF r.user_id IS NULL OR r.declared_bytes IS NULL THEN
    RAISE EXCEPTION 'share_create: user_id and declared_bytes are required';
  END IF;

  -- One create at a time, everywhere: the checks below and the insert see
  -- every earlier create. Released at commit.
  PERFORM pg_advisory_xact_lock(2026120823);

  is_new := p_new_user_limit IS NOT NULL AND NOT public.share_user_approved(r.user_id);
  tier := CASE WHEN is_new THEN 'new' ELSE 'approved' END;
  max_open := CASE WHEN is_new THEN least(coalesce(p_new_max_open, p_max_open), p_max_open)
                   ELSE p_max_open END;
  user_limit := CASE WHEN is_new THEN least(p_new_user_limit, p_user_limit) ELSE p_user_limit END;

  SELECT count(*) INTO n_open FROM public.shares
  WHERE user_id = r.user_id AND status IN ('uploading', 'uploaded');
  IF n_open >= max_open THEN
    RETURN jsonb_build_object('reason', 'open', 'open', n_open, 'tier', tier);
  END IF;

  SELECT count(*) INTO n_today FROM public.shares
  WHERE user_id = r.user_id AND created_at > now() - interval '24 hours';
  IF n_today >= p_max_per_day THEN
    RETURN jsonb_build_object('reason', 'daily', 'count', n_today, 'tier', tier);
  END IF;

  used := public.share_usage_user(r.user_id);
  IF used + r.declared_bytes > user_limit THEN
    RETURN jsonb_build_object('reason', 'user', 'used', used, 'tier', tier);
  END IF;

  total := public.share_usage_total() + r.declared_bytes;
  IF total > p_global_cap THEN
    RETURN jsonb_build_object('reason', 'global', 'used', total - r.declared_bytes, 'tier', tier);
  END IF;

  IF is_new THEN
    new_total := public.share_usage_new() + r.declared_bytes;
    IF p_new_pool IS NOT NULL AND new_total > p_new_pool THEN
      RETURN jsonb_build_object(
        'reason', 'pool', 'used', new_total - r.declared_bytes, 'tier', tier);
    END IF;
  END IF;

  INSERT INTO public.shares (
    user_id, uploader_email, app, kinds, title, notes, meta, files, declared_bytes,
    benchmark_ok, rights_attested, protocol_attested, terms_accepted, credit_name,
    credit_lab, contact_ok, terms_version, status
  ) VALUES (
    r.user_id, r.uploader_email, r.app, r.kinds, r.title, r.notes,
    coalesce(r.meta, '{}'::jsonb), r.files, r.declared_bytes,
    coalesce(r.benchmark_ok, false), r.rights_attested, r.protocol_attested,
    r.terms_accepted, r.credit_name, r.credit_lab, r.contact_ok, r.terms_version, 'uploading'
  )
  RETURNING id INTO new_id;

  RETURN jsonb_build_object('id', new_id, 'tier', tier, 'total', total, 'new_total', new_total);
END
$$;

REVOKE ALL ON FUNCTION public.share_user_approved(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_usage_new() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION
  public.share_create(JSONB, INTEGER, BIGINT, BIGINT, INTEGER, INTEGER, BIGINT, BIGINT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_user_approved(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_usage_new() TO service_role;
GRANT EXECUTE ON FUNCTION
  public.share_create(JSONB, INTEGER, BIGINT, BIGINT, INTEGER, INTEGER, BIGINT, BIGINT)
  TO service_role;

COMMIT;
