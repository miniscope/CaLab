-- CaLab shares: data a signed-in user shares privately with the CaLab team
-- (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
--
-- Donation project ("Cala") only, like 020/021; never applied to the main
-- project, and not part of schema_fingerprint() (019), which checks the main
-- project. Leaves cala_donations untouched.
--
-- Files live in the Cloudflare R2 bucket under shares/<share_id>/<file name>;
-- this table holds each share's metadata, declared file list and status.
-- Each share belongs to the login that uploaded it; only that login and the
-- CaLab team (admins) see it:
--
--   uploading -> uploaded -> approved -> backed_up
--                         \-> rejected                (files deleted)
--   any status -> deleted  (uploader or admin; files deleted)
--
-- Write path: ONLY the `share` edge function (supabase/functions/share), with
-- the service_role key. It checks sign-in, ownership and every limit.
--
-- API roles (anon / authenticated):
--   * SELECT: shares: own rows, admin all.
--   * INSERT / UPDATE / DELETE: none (revoked; the preamble mirrors Supabase's
--     default GRANT ALL to anon/authenticated, so revoking closes it).
--   * Helper functions: service_role only.
--
-- `shares.uploads` maps a file name to the id of its unfinished S3 multipart
-- upload ({"big.avi": "<upload id>"}). The edge function claims and releases
-- entries atomically (share_upload_claim / share_upload_release), resumes from
-- it, and aborts what is left on delete and on the stale sweep.
--
-- CHECKs mirror the edge function's validation (readable errors there; these
-- are the backstop).

BEGIN;

-- ── shares ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- No cascade: a user who still has shares cannot be deleted by accident;
  -- delete (or move) their shares first.
  user_id UUID NOT NULL REFERENCES auth.users(id),
  -- The uploader's sign-in email at create time (for admins).
  uploader_email TEXT,
  app TEXT NOT NULL,
  kinds TEXT[] NOT NULL,
  title TEXT NOT NULL,
  notes TEXT,
  -- Biology / optics fields and app-specific extras.
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- [{name, bytes, sha256, kind}, ...]
  files JSONB NOT NULL,
  declared_bytes BIGINT NOT NULL,
  benchmark_ok BOOLEAN NOT NULL DEFAULT false,
  rights_attested BOOLEAN NOT NULL,
  protocol_attested BOOLEAN NOT NULL,
  credit_name TEXT,
  credit_lab TEXT,
  contact_ok BOOLEAN NOT NULL,
  -- The version of the sharing terms agreed to (the edge function's
  -- SHARE_TERMS_VERSION at create time).
  terms_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading',
  review_note TEXT,
  -- solaris confirmed it removed its copy of a deleted share.
  backup_removed BOOLEAN NOT NULL DEFAULT false,
  -- Unfinished multipart uploads: {"<file name>": "<upload id>"}.
  uploads JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  uploaded_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  backed_up_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,

  CONSTRAINT valid_share_status CHECK (
    status IN ('uploading', 'uploaded', 'approved', 'rejected', 'backed_up', 'deleted')
  ),
  CONSTRAINT valid_share_app CHECK (app IN ('cala', 'cabana', 'cadecon', 'catune', 'general')),
  CONSTRAINT valid_share_kinds CHECK (
    cardinality(kinds) BETWEEN 1 AND 5
    AND kinds <@ ARRAY['raw-imaging', 'behavior', 'traces', 'results', 'other']::text[]
  ),
  CONSTRAINT valid_share_title CHECK (length(btrim(title)) BETWEEN 1 AND 200 AND length(title) <= 200),
  CONSTRAINT valid_share_notes_len CHECK (length(notes) <= 4000),
  -- The edge function caps meta at 16 kB of compact JSON; jsonb's text form
  -- adds a space after every ':' and ',', hence the headroom here.
  CONSTRAINT valid_share_meta CHECK (
    jsonb_typeof(meta) = 'object' AND octet_length(meta::text) <= 24576
  ),
  CONSTRAINT valid_share_files CHECK (
    jsonb_typeof(files) = 'array' AND jsonb_array_length(files) BETWEEN 1 AND 10000
  ),
  CONSTRAINT valid_share_declared_bytes CHECK (declared_bytes > 0),
  CONSTRAINT valid_share_rights_attested CHECK (rights_attested = true),
  CONSTRAINT valid_share_protocol_attested CHECK (protocol_attested = true),
  CONSTRAINT valid_share_uploader_email_len CHECK (length(uploader_email) <= 320),
  CONSTRAINT valid_share_credit_name_len CHECK (length(credit_name) <= 120),
  CONSTRAINT valid_share_credit_lab_len CHECK (length(credit_lab) <= 200),
  CONSTRAINT valid_share_terms_version CHECK (length(btrim(terms_version)) BETWEEN 1 AND 40),
  CONSTRAINT valid_share_review_note_len CHECK (length(review_note) <= 1000),
  CONSTRAINT valid_share_uploads CHECK (jsonb_typeof(uploads) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_shares_user_id ON public.shares (user_id);
CREATE INDEX IF NOT EXISTS idx_shares_status ON public.shares (status);

-- updated_at follows every UPDATE (the stale sweep keys on it).
CREATE OR REPLACE FUNCTION public.shares_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.shares_touch_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS shares_updated_at ON public.shares;
CREATE TRIGGER shares_updated_at
  BEFORE UPDATE ON public.shares
  FOR EACH ROW
  EXECUTE FUNCTION public.shares_touch_updated_at();

-- ── Service-role helpers (edge function) ────────────────────────────────────

-- Bytes held by a user's shares (every share not rejected or deleted).
CREATE OR REPLACE FUNCTION public.share_usage_user(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(declared_bytes), 0)::bigint FROM public.shares
  WHERE user_id = p_user_id AND status NOT IN ('rejected', 'deleted')
$$;

-- Bytes held by all shares (the bucket cap).
CREATE OR REPLACE FUNCTION public.share_usage_total()
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(declared_bytes), 0)::bigint FROM public.shares
  WHERE status NOT IN ('rejected', 'deleted')
$$;

-- Record the multipart upload of a file unless one is recorded already, and
-- only while the share is uploading. Returns the upload id now on record
-- (p_upload_id, or the one another request recorded first), or NULL when the
-- share is not uploading.
CREATE OR REPLACE FUNCTION public.share_upload_claim(
  p_share_id UUID, p_name TEXT, p_upload_id TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  current_id TEXT;
BEGIN
  UPDATE public.shares
  SET uploads = uploads || jsonb_build_object(p_name, p_upload_id)
  WHERE id = p_share_id AND status = 'uploading' AND NOT (uploads ? p_name);
  IF FOUND THEN
    RETURN p_upload_id;
  END IF;
  SELECT uploads ->> p_name INTO current_id FROM public.shares
  WHERE id = p_share_id AND status = 'uploading';
  RETURN current_id;
END
$$;

-- Forget a file's multipart upload (completed or gone), if it is still the
-- one on record. Returns true when an entry was removed.
CREATE OR REPLACE FUNCTION public.share_upload_release(
  p_share_id UUID, p_name TEXT, p_upload_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.shares
  SET uploads = uploads - p_name
  WHERE id = p_share_id AND uploads ->> p_name = p_upload_id;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION public.share_usage_user(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_usage_total() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_upload_claim(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_upload_release(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.share_usage_user(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_usage_total() TO service_role;
GRANT EXECUTE ON FUNCTION public.share_upload_claim(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_upload_release(UUID, TEXT, TEXT) TO service_role;

-- ── Privileges ──────────────────────────────────────────────────────────────

ALTER TABLE public.shares ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.shares
  FROM anon, authenticated;

-- ── Policies ────────────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "Uploader or admin read shares" ON public.shares;
CREATE POLICY "Uploader or admin read shares"
  ON public.shares FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id OR public.is_admin());

COMMIT;
