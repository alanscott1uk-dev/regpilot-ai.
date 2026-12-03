import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Prevent source migrations from re-introducing caller-dependent lookup paths
// in audit and evaluation immutability guards.
const guards = [
  ['prisma/changes/quality-evaluations.sql', 'regpilot_evaluation_case_immutable'],
  ['prisma/changes/quality-evaluations.sql', 'regpilot_evaluation_answer_immutable'],
  ['prisma/changes/quality-evaluations.sql', 'regpilot_evaluation_run_immutable'],
  ['prisma/changes/policy-effectivity.sql', 'regpilot_document_attestation_immutable'],
];
for (const [path, name] of guards) {
  test(`${name} pins its function search path`, () => {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.ok(
      source.includes(`FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS`),
      `Function ${name} must pin an empty search path in its original definition`,
    );
  });
}
test('existing installations have an explicit immutable-trigger remediation', () => {
  const source = readFileSync(new URL('../prisma/releases/20261203_immutable_trigger_search_paths.sql', import.meta.url), 'utf8');
  for (const [, name] of guards) {
    assert.ok(source.includes(`ALTER FUNCTION public.${name}() SET search_path = '';`));
  }
});
