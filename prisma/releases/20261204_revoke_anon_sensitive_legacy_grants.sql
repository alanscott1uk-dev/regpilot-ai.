-- Applied and verified on staging 2026-12-04.
-- Prevent anonymous Data API access to legacy organisation profile and evidence intake.
-- Existing RLS policies remain in place for authenticated organisation members.
-- Production does not contain these two legacy tables; do not run there.
BEGIN;
REVOKE ALL ON TABLE public.evidence_upload_intake FROM anon;
REVOKE ALL ON TABLE public.organization_compliance_profiles FROM anon;
COMMIT;
