-- CaLab Data Sharing Terms v2 (donation project only, like 020-023).
-- Idempotent: safe to run again.
--
--   * share_terms: the text of every version of the sharing terms, so the
--     exact wording a share was made under can always be shown. Readable by
--     anyone; written only by migrations. A version's text never changes.
--   * shares.terms_version references share_terms.
--   * shares.terms_accepted: the "I agree to the CaLab Data Sharing Terms"
--     box. Required (true) on every share made under v2 or later; NULL on v1
--     shares, whose rights box carried the agreement.
--   * share_create() writes terms_accepted.

BEGIN;

-- ── share_terms ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.share_terms (
  version TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  -- The numbered points, in order: [{"heading"?: text, "text": text}, ...].
  points JSONB NOT NULL CHECK (jsonb_typeof(points) = 'array'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.share_terms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone reads share terms" ON public.share_terms;
CREATE POLICY "Anyone reads share terms" ON public.share_terms FOR SELECT USING (true);

REVOKE ALL ON public.share_terms FROM anon, authenticated;
GRANT SELECT ON public.share_terms TO anon, authenticated;

INSERT INTO public.share_terms (version, title, points, published_at) VALUES
(
  '2026-12-v1',
  'CaLab Data Sharing Terms (v1)',
  '[
  {
    "text": "You keep ownership. CaLab may use the data internally to develop and test its tools."
  },
  {
    "text": "Your data is never published or shared outside CaLab without your permission."
  },
  {
    "text": "If we use your data, you and your lab are credited in every resulting paper and release."
  },
  {
    "text": "On request, the CaLab team deletes your data from CaLab storage and our backup."
  },
  {
    "text": "You confirm you may share the data and the animal work was approved."
  }
]'::jsonb,
  '2026-12-08T00:00:00Z'
),
(
  '2026-12-v2',
  'CaLab Data Sharing Terms (v2)',
  '[
  {
    "heading": "Copyright",
    "text": "You, or your institution, keep the copyright and all other rights in the data you upload."
  },
  {
    "heading": "License",
    "text": "You give the CaLab team a royalty-free, non-exclusive, non-transferable license to store the data privately, analyze it, and make derivative works from it, only to develop, test and validate the CaLab tools."
  },
  {
    "heading": "No distribution",
    "text": "The CaLab team does not publish, share or distribute the data, or any derivative work from which it could be rebuilt, outside the team without your written permission. Results that do not contain the data and cannot rebuild it, such as accuracy figures, benchmark scores and default settings, may appear in CaLab software, documentation and papers."
  },
  {
    "heading": "Credit",
    "text": "If the data contributes to a CaLab paper, you and your lab are named in its acknowledgments. If it contributes to a software release, you are named on the Data contributors page of the CaLab documentation."
  },
  {
    "heading": "Deletion",
    "text": "On request, the CaLab team deletes your data from CaLab storage and its backup within 30 days, and the license ends. Results already released under point 3 stay released."
  },
  {
    "heading": "Your confirmation",
    "text": "You confirm that you may share the data, that the animal work was approved, and that the data holds no human-subject or personally identifying information."
  },
  {
    "heading": "Security and liability",
    "text": "The CaLab team keeps the data with access limited to the team, and tells you if a security incident affects it. The service is provided as is. As far as the law allows, the CaLab team is not liable for loss of the data, unauthorized access to it, or damages arising from the service."
  }
]'::jsonb,
  now()
)
ON CONFLICT (version) DO NOTHING;

-- ── shares ──────────────────────────────────────────────────────────────────

ALTER TABLE public.shares ADD COLUMN IF NOT EXISTS terms_accepted BOOLEAN;

ALTER TABLE public.shares DROP CONSTRAINT IF EXISTS valid_share_terms_accepted;
ALTER TABLE public.shares ADD CONSTRAINT valid_share_terms_accepted CHECK (
  terms_accepted IS TRUE OR (terms_accepted IS NULL AND terms_version = '2026-12-v1')
);

ALTER TABLE public.shares DROP CONSTRAINT IF EXISTS shares_terms_version_fkey;
ALTER TABLE public.shares ADD CONSTRAINT shares_terms_version_fkey
  FOREIGN KEY (terms_version) REFERENCES public.share_terms (version);

-- ── share_create ────────────────────────────────────────────────────────────

-- As in 023, and writes terms_accepted.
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
    benchmark_ok, rights_attested, protocol_attested, terms_accepted, credit_name,
    credit_lab, contact_ok, terms_version, status
  ) VALUES (
    r.user_id, r.uploader_email, r.app, r.kinds, r.title, r.notes,
    coalesce(r.meta, '{}'::jsonb), r.files, r.declared_bytes,
    coalesce(r.benchmark_ok, false), r.rights_attested, r.protocol_attested,
    r.terms_accepted, r.credit_name, r.credit_lab, r.contact_ok, r.terms_version, 'uploading'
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
