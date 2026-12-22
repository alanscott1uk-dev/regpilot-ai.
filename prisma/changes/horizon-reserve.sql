-- Public metadata only. Keep control of collection outside the public API schema.
BEGIN;
CREATE SCHEMA IF NOT EXISTS regpilot_recovery;
REVOKE ALL ON SCHEMA regpilot_recovery FROM PUBLIC;
CREATE TABLE IF NOT EXISTS regpilot_recovery.horizon (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 lease uuid, expires timestamptz, retry_at timestamptz,
 failures integer NOT NULL DEFAULT 0, last_attempt timestamptz,
 collected timestamptz, packed bytea, digest text,
 CHECK (packed IS NULL OR octet_length(packed)<=4200000)
);
REVOKE ALL ON regpilot_recovery.horizon FROM PUBLIC;
INSERT INTO regpilot_recovery.horizon(singleton) VALUES(true) ON CONFLICT DO NOTHING;
COMMIT;
