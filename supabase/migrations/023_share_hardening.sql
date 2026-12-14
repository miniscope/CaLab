-- CaLab shares hardening (security review of 022; donation project only, like
-- 020-022). Idempotent: safe to run again.
--
--   * shares.objects_purged: the `share` edge function sets it false when a
--     share is deleted or rejected (or swept as stale) and purges its objects;
--     a follow-up purge on ingest_list, run once every presigned URL handed
--     out for the share has expired, aborts and deletes again and sets it
--     true. Rows that are deleted / rejected already start false, so they are
--     purged once more.
--   * share_create(): checks every limit and inserts in one transaction under
--     a global advisory lock (traffic is tiny), so parallel creates cannot
--     overshoot the open-shares limit, the storage limits or the daily create
--     limit. The limits come from the edge function's env.
--
-- Service role only, like the other share helpers.

BEGIN;

-- ── objects_purged ──────────────────────────────────────────────────────────

ALTER TABLE public.shares
  ADD COLUMN IF NOT EXISTS objects_purged BOOLEAN NOT NULL DEFAULT false;

-- The follow-up purge looks for deleted / rejected shares not purged yet.
CREATE INDEX IF NOT EXISTS idx_shares_purge_pending ON public.shares (status)
  WHERE NOT objects_purged AND status IN ('deleted', 'rejected');

-- The daily create limit counts a user's shares by created_at.
CREATE INDEX IF NOT EXISTS idx_shares_user_created ON public.shares (user_id, created_at);

-- ── share_create ────────────────────────────────────────────────────────────

-- Insert a share (p_row: the columns the edge function writes, as JSON) if
-- every limit allows it. Returns {"id": <uuid>} or the refusal:
--   {"reason": "open",   "open": n}   n shares uploading / uploaded >= p_max_open
--   {"reason": "daily",  "count": n}  n shares created in 24 h >= p_max_per_day
--   {"reason": "user",   "used": b}   used + declared > p_user_limit
--   {"reason": "global", "used": b}   all shares + declared > p_global_cap
-- Usage counts every share not rejected or deleted (share_usage_user / _total).
CREATE OR REPLACE FUNCTION public.share_create(
  p_row JSONB,
  p_max_open INTEGER,
  p_user_limit BIGINT,
  p_global_cap BIGINT,
  p_max_per_day INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  r public.shares;
  n_open INTEGER;
  n_today INTEGER;
  used BIGINT;
  new_id UUID;
BEGIN
  r := jsonb_populate_record(NULL::public.shares, p_row);
  IF r.user_id IS NULL OR r.declared_bytes IS NULL THEN
    RAISE EXCEPTION 'share_create: user_id and declared_bytes are required';
  END IF;

  -- One create at a time, everywhere: the checks below and the insert see
  -- every earlier create. Released at commit.
  PERFORM pg_advisory_xact_lock(2026120823);

  SELECT count(*) INTO n_open FROM public.shares
  WHERE user_id = r.user_id AND status IN ('uploading', 'uploaded');
  IF n_open >= p_max_open THEN
    RETURN jsonb_build_object('reason', 'open', 'open', n_open);
  END IF;

  SELECT count(*) INTO n_today FROM public.shares
  WHERE user_id = r.user_id AND created_at > now() - interval '24 hours';
  IF n_today >= p_max_per_day THEN
    RETURN jsonb_build_object('reason', 'daily', 'count', n_today);
  END IF;

  used := public.share_usage_user(r.user_id);
  IF used + r.declared_bytes > p_user_limit THEN
    RETURN jsonb_build_object('reason', 'user', 'used', used);
  END IF;

  used := public.share_usage_total();
  IF used + r.declared_bytes > p_global_cap THEN
    RETURN jsonb_build_object('reason', 'global', 'used', used);
  END IF;

  INSERT INTO public.shares (
    user_id, uploader_email, app, kinds, title, notes, meta, files, declared_bytes,
    benchmark_ok, rights_attested, protocol_attested, credit_name, credit_lab,
    contact_ok, terms_version, status
  ) VALUES (
    r.user_id, r.uploader_email, r.app, r.kinds, r.title, r.notes,
    coalesce(r.meta, '{}'::jsonb), r.files, r.declared_bytes,
    coalesce(r.benchmark_ok, false), r.rights_attested, r.protocol_attested,
    r.credit_name, r.credit_lab, r.contact_ok, r.terms_version, 'uploading'
  )
  RETURNING id INTO new_id;
  RETURN jsonb_build_object('id', new_id);
END
$$;

REVOKE ALL ON FUNCTION public.share_create(JSONB, INTEGER, BIGINT, BIGINT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_create(JSONB, INTEGER, BIGINT, BIGINT, INTEGER)
  TO service_role;

COMMIT;
