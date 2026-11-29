import type { ConnectorCheck } from './github';

type State = ConnectorCheck['status'];
type Setting = { id: string; label: string; path: string[]; inherited?: boolean };

const gitlab: Setting[] = [
  { id: 'gitlab-successful-pipeline', label: 'A successful pipeline is required to merge', path: ['only_allow_merge_if_pipeline_succeeds'] },
  { id: 'gitlab-resolved-discussions', label: 'All discussions must be resolved before merge', path: ['only_allow_merge_if_all_discussions_are_resolved'] },
];
const buckets: Setting[] = [
  { id: 'gcs-uniform-access', label: 'Uniform bucket-level access enabled', path: ['iamConfiguration', 'uniformBucketLevelAccess', 'enabled'] },
  { id: 'gcs-public-access-prevention', label: 'Public access prevention enforced', path: ['iamConfiguration', 'publicAccessPrevention'], inherited: true },
  { id: 'gcs-object-versioning', label: 'Object versioning enabled', path: ['versioning', 'enabled'] },
];

function field(row: unknown, key: string): unknown {
  if (row && typeof row === 'object' && Object.hasOwn(row, key)) return (row as Record<string, unknown>)[key];
}

export function nativeProductSettings(app: string, action: string, rows: unknown[]): ConnectorCheck[] | undefined {
  const isBucket = app === 'google_cloud' && action === 'list-buckets';
  const settings = isBucket ? buckets : app === 'gitlab' && action === 'list-projects' ? gitlab : undefined;
  if (!settings) return;
  return settings.map(setting => {
    const counts: Record<State, number> = { PASS: 0, FAIL: 0, UNKNOWN: 0 };
    for (const row of rows) {
      let value = isBucket ? field(row, 'metadata') ?? row : row;
      for (const key of setting.path) value = field(value, key);
      // Inherited prevention depends on a separate organisation policy.
      const state: State = setting.inherited ? value === 'enforced' ? 'PASS' : 'UNKNOWN'
        : value === true ? 'PASS' : value === false ? 'FAIL' : 'UNKNOWN';
      counts[state]++;
    }
    return {
      id: setting.id, label: setting.label,
      status: counts.FAIL ? 'FAIL' : !rows.length || counts.UNKNOWN ? 'UNKNOWN' : 'PASS',
      observed: counts.PASS + ' passed, ' + counts.FAIL + ' failed, ' + counts.UNKNOWN + ' unknown across ' + rows.length + ' returned resources.',
      nextStep: setting.inherited ? 'Check the bucket setting and the effective organisation policy for inherited enforcement.'
        : 'Inspect the setting in the source account and compare it with the next scheduled read.',
      sourceUrl: isBucket ? 'https://docs.cloud.google.com/storage/docs/json_api/v1/buckets' : 'https://docs.gitlab.com/api/projects/',
    };
  });
}
