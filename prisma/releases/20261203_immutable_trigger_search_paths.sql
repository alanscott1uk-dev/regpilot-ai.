-- Staging hardening recorded on 2026-12-03.
-- Idempotent for environments where the four immutable-record triggers exist.
-- Does not replace function bodies, alter permissions, or change customer data.
-- Apply after the corresponding quality-evaluations and policy-effectivity changes.
BEGIN;
ALTER FUNCTION public.regpilot_document_attestation_immutable() SET search_path = '';
ALTER FUNCTION public.regpilot_evaluation_case_immutable() SET search_path = '';
ALTER FUNCTION public.regpilot_evaluation_answer_immutable() SET search_path = '';
ALTER FUNCTION public.regpilot_evaluation_run_immutable() SET search_path = '';
COMMIT;
