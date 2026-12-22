import {REGULATORY_SOURCES, officialSourceUrl} from '../regulatory-sources.mjs';
import type {HorizonReport} from './model';
import {z} from 'zod';

const probeSchema = z.object({
  format:z.literal('regpilot-official-source-probe-v1'), runId:z.string(), commit:z.string(),
  checkedAt:z.iso.datetime(), total:z.number().int(), automatic:z.number().int(),
  textRetrieved:z.number().int(), unavailable:z.number().int(), manualRefresh:z.number().int(),
  results:z.array(z.object({
    id:z.string(), url:z.string(), checkedAt:z.string().nullable(),
    state:z.enum(['text-retrieved','unavailable','manual-refresh']),
    textHash:z.string().nullable(), characters:z.number().int(),
  })).max(REGULATORY_SOURCES.length),
});

// Use a bounded, human-readable v1 limitation so strict legacy readers and
// independent publisher validation continue to accept the same feed format.
// Only trusted catalogue labels and counts may cross into the public feed.
export function catalogueNote(input:unknown, report:Pick<HorizonReport,'runId'|'codeCommit'|'generatedAt'>) {
  const parsed = probeSchema.safeParse(input);
  if (!parsed.success) return null;
  const p = parsed.data;
  const age = Date.parse(report.generatedAt)-Date.parse(p.checkedAt);
  if (!report.runId || !report.codeCommit || report.runId !== p.runId || report.codeCommit !== p.commit ||
      !Number.isFinite(age) || age < 0 || age > 720000 || p.total !== REGULATORY_SOURCES.length ||
      p.results.length !== p.total) return null;
  const records = new Map(p.results.map(row => [row.id,row]));
  const failures:string[] = [];
  let manual=0, retrieved=0;
  for (const source of REGULATORY_SOURCES) {
    const row = records.get(source.id);
    if (!row || row.url !== officialSourceUrl(source)) return null;
    if (source.refreshMode === 'manual') {
      if (row.state !== 'manual-refresh' || row.checkedAt !== null) return null;
      manual++;
      continue;
    }
    if (row.checkedAt !== p.checkedAt) return null;
    if (row.state === 'text-retrieved' && row.characters >= 80 && /^[a-f0-9]{64}$/.test(row.textHash ?? '')) retrieved++;
    else if (row.state === 'unavailable') failures.push(source.id);
    else return null;
  }
  if (retrieved !== p.textRetrieved || manual !== p.manualRefresh ||
      failures.length !== p.unavailable || retrieved+failures.length !== p.automatic) return null;
  const description = 'Catalogue text check · '+retrieved+' of '+p.automatic+' automatic texts retrieved · '+manual+' manual.';
  const names = failures.slice(0,4).join(', ');
  const detail = failures.length ? ' Unavailable: '+names+(failures.length>4?' and '+(failures.length-4)+' more':'')+'.' : '';
  return description.length+detail.length <= 400 ? description+detail : description+' '+failures.length+' unavailable.';
}
