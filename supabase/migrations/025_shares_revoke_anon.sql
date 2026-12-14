-- CaLab shares: the anon role holds no privilege on `shares` (donation
-- project only, like 020-024). Idempotent: safe to run again.
--
-- Row level security already hides every share from anon: the only policy
-- (022) is for `authenticated`, own rows or admin. This takes the table
-- privilege away as well, so a read with the public anon key is refused
-- outright and does not depend on the policies staying as they are.
--
-- Signed-in users keep SELECT (their own shares, through the 022 policy);
-- all writes stay with the `share` edge function (service role).

BEGIN;

REVOKE ALL ON public.shares FROM PUBLIC, anon;

COMMIT;
