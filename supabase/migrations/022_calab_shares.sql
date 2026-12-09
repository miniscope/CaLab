-- CaLab shares: labs, lab members and shared data
-- (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
--
-- Donation project ("Cala") only, like 020/021; never applied to the main
-- project, and not part of schema_fingerprint() (019), which checks the main
-- project. Leaves cala_donations untouched.
--
-- Files live in the Cloudflare R2 bucket under shares/<share_id>/<file name>;
-- these tables hold the labs, who belongs to them, and each share's metadata,
-- declared file list and status:
--
--   uploading -> uploaded -> approved -> backed_up
--                         \-> rejected                (files deleted)
--   any status -> deleted  (uploader, lab manager or admin; files deleted)
--
-- Write path: ONLY the `share` edge function (supabase/functions/share), with
-- the service_role key. It checks sign-in, lab membership and every limit.
--
-- API roles (anon / authenticated):
--   * SELECT: shares: own rows, rows of a lab the caller belongs to, admin all.
--             labs: labs the caller belongs to, admin all.
--             lab_members: members of the caller's labs, admin all.
--   * INSERT / UPDATE / DELETE: none (revoked; the preamble mirrors Supabase's
--     default GRANT ALL to anon/authenticated, so revoking closes it).
--   * Helper functions: service_role only (user_id_by_email reads auth.users).
--
-- `shares.uploads` maps a file name to the id of its unfinished S3 multipart
-- upload ({"big.avi": "<upload id>"}). The edge function claims and releases
-- entries atomically (share_upload_claim / share_upload_release), resumes from
-- it, and aborts what is left on delete and on the stale sweep.
--
-- CHECKs mirror the edge function's validation (readable errors there; these
-- are the backstop).

BEGIN;

-- ── labs ────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.labs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  pi TEXT,
  institution TEXT,
  -- NULL: the edge function's SHARE_LAB_LIMIT_BYTES. Set by an admin.
  limit_bytes BIGINT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT valid_lab_name CHECK (length(btrim(name)) BETWEEN 1 AND 120 AND length(name) <= 120),
  CONSTRAINT valid_lab_pi_len CHECK (length(pi) <= 120),
  CONSTRAINT valid_lab_institution_len CHECK (length(institution) <= 200),
  CONSTRAINT valid_lab_limit_bytes CHECK (limit_bytes >= 0)
);

-- ── lab_members ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.lab_members (
  lab_id UUID NOT NULL REFERENCES public.labs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lab_id, user_id),

  CONSTRAINT valid_lab_member_role CHECK (role IN ('member', 'manager')),
  CONSTRAINT valid_lab_member_email_len CHECK (length(email) <= 320)
);

CREATE INDEX IF NOT EXISTS idx_lab_members_user_id ON public.lab_members (user_id);

-- ── shares ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- No cascade: a user who still has shares cannot be deleted by accident;
  -- delete (or move) their shares first.
  user_id UUID NOT NULL REFERENCES auth.users(id),
  -- The uploader's sign-in email at create time (for lab members and admins).
  uploader_email TEXT,
  -- NULL: the uploader's personal space.
  lab_id UUID REFERENCES public.labs(id),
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
  CONSTRAINT valid_share_review_note_len CHECK (length(review_note) <= 1000),
  CONSTRAINT valid_share_uploads CHECK (jsonb_typeof(uploads) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_shares_user_id ON public.shares (user_id);
CREATE INDEX IF NOT EXISTS idx_shares_lab_id ON public.shares (lab_id);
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

-- ── Membership helper (RLS) ─────────────────────────────────────────────────

-- Labs the caller belongs to. SECURITY DEFINER so the lab_members policy can
-- use it without recursing into its own RLS.
CREATE OR REPLACE FUNCTION public.my_lab_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT lab_id FROM public.lab_members WHERE user_id = auth.uid()
$$;

REVOKE ALL ON FUNCTION public.my_lab_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_lab_ids() TO authenticated, service_role;

-- ── Service-role helpers (edge function) ────────────────────────────────────

-- A signed-in (non-anonymous) user's id by email, for lab_add_member.
CREATE OR REPLACE FUNCTION public.user_id_by_email(p_email TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT u.id FROM auth.users u
  WHERE lower(u.email) = lower(btrim(p_email)) AND NOT coalesce(u.is_anonymous, false)
  ORDER BY u.created_at
  LIMIT 1
$$;

-- Bytes held by a lab's shares (every share not rejected or deleted).
CREATE OR REPLACE FUNCTION public.share_usage(p_lab_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(declared_bytes), 0)::bigint FROM public.shares
  WHERE lab_id = p_lab_id AND status NOT IN ('rejected', 'deleted')
$$;

-- Bytes held by a user's personal shares (lab_id NULL).
CREATE OR REPLACE FUNCTION public.share_usage_user(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(sum(declared_bytes), 0)::bigint FROM public.shares
  WHERE user_id = p_user_id AND lab_id IS NULL AND status NOT IN ('rejected', 'deleted')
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

-- Create a lab with its first manager in one transaction.
CREATE OR REPLACE FUNCTION public.share_lab_create(
  p_name TEXT, p_pi TEXT, p_institution TEXT, p_user_id UUID, p_email TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  new_id UUID;
BEGIN
  INSERT INTO public.labs (name, pi, institution, created_by)
  VALUES (p_name, p_pi, p_institution, p_user_id)
  RETURNING id INTO new_id;
  INSERT INTO public.lab_members (lab_id, user_id, email, role)
  VALUES (new_id, p_user_id, p_email, 'manager');
  RETURN new_id;
END
$$;

-- Remove a member unless they are the lab's last manager. The lab row lock
-- serialises concurrent removals. Returns 'ok', 'not_member' or 'last_manager'.
CREATE OR REPLACE FUNCTION public.share_lab_remove_member(p_lab_id UUID, p_user_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  member_role TEXT;
  managers INTEGER;
BEGIN
  PERFORM 1 FROM public.labs WHERE id = p_lab_id FOR UPDATE;
  SELECT role INTO member_role FROM public.lab_members
  WHERE lab_id = p_lab_id AND user_id = p_user_id;
  IF member_role IS NULL THEN
    RETURN 'not_member';
  END IF;
  IF member_role = 'manager' THEN
    SELECT count(*) INTO managers FROM public.lab_members
    WHERE lab_id = p_lab_id AND role = 'manager';
    IF managers <= 1 THEN
      RETURN 'last_manager';
    END IF;
  END IF;
  DELETE FROM public.lab_members WHERE lab_id = p_lab_id AND user_id = p_user_id;
  RETURN 'ok';
END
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

REVOKE ALL ON FUNCTION public.user_id_by_email(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_usage(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_usage_user(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_usage_total() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_lab_create(TEXT, TEXT, TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_lab_remove_member(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_upload_claim(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.share_upload_release(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.user_id_by_email(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_usage(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_usage_user(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_usage_total() TO service_role;
GRANT EXECUTE ON FUNCTION public.share_lab_create(TEXT, TEXT, TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_lab_remove_member(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_upload_claim(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.share_upload_release(UUID, TEXT, TEXT) TO service_role;

-- ── Privileges ──────────────────────────────────────────────────────────────

ALTER TABLE public.labs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shares ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.labs
  FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.lab_members
  FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.shares
  FROM anon, authenticated;

-- ── Policies ────────────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "Members or admin read labs" ON public.labs;
CREATE POLICY "Members or admin read labs"
  ON public.labs FOR SELECT
  TO authenticated
  USING (id IN (SELECT public.my_lab_ids()) OR public.is_admin());

DROP POLICY IF EXISTS "Co-members or admin read lab members" ON public.lab_members;
CREATE POLICY "Co-members or admin read lab members"
  ON public.lab_members FOR SELECT
  TO authenticated
  USING (lab_id IN (SELECT public.my_lab_ids()) OR public.is_admin());

DROP POLICY IF EXISTS "Uploader, lab members or admin read shares" ON public.shares;
CREATE POLICY "Uploader, lab members or admin read shares"
  ON public.shares FOR SELECT
  TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR lab_id IN (SELECT public.my_lab_ids())
    OR public.is_admin()
  );

COMMIT;
