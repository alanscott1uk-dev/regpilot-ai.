import {REGULATORY_SOURCES, officialSourceUrl} from '../regulatory-sources.mjs';
import type {HorizonReport} from './model';
import {z} from 'zod';
import {createHash} from 'node:crypto';

const probeSchema = z.object({
  format:z.literal('regpilot-official-source-probe-v1'), runId:z.string(), commit:z.string(),
  checkedAt:z.iso.datetime(), total:z.number().int(), automatic:z.number().int(),
  textRetrieved:z.number().int(), unavailable:z.number().int(), manualRefresh:z.number().int(),
  results:z.array(z.object({
    id:z.string(), url:z.string(), checkedAt:z.string().nullable(),
    state:z.enum(['text-retrieved','unavailable','manual-refresh']),
    textHash:z.string().nullable(), characters:z.number().int(), httpStatus:z.number().int().optional(),
  })).max(REGULATORY_SOURCES.length),
});

// Use a bounded, human-readable v1 limitation so strict legacy readers and
// independent publisher validation continue to accept the same feed format.
// Only trusted catalogue labels and counts may cross into the public feed.
export function catalogueEvidence(input:unknown, report:Pick<HorizonReport,'runId'|'codeCommit'|'generatedAt'>) {
  const parsed = probeSchema.safeParse(input);
  if (!parsed.success) return null;
  const p = parsed.data;
  const age = Date.parse(report.generatedAt)-Date.parse(p.checkedAt);
  if (!report.runId || !report.codeCommit || report.runId !== p.runId || report.codeCommit !== p.commit ||
      !Number.isFinite(age) || age < 0 || age > 720000 || p.total !== REGULATORY_SOURCES.length ||
      p.results.length !== p.total) return null;
  const records = new Map(p.results.map(row => [row.id,row]));
  const failures:string[] = [];
  const codes:string[]=[];
  let manual=0, retrieved=0;
  for (const source of REGULATORY_SOURCES) {
    const row = records.get(source.id);
    if (!row || row.url !== officialSourceUrl(source)) return null;
    if (source.refreshMode === 'manual') {
      if (row.state !== 'manual-refresh' || row.checkedAt !== null || row.textHash!==null || row.characters!==0) return null;
      codes.push('M');manual++;
      continue;
    }
    if (row.checkedAt !== p.checkedAt) return null;
    if (row.state === 'text-retrieved' && row.characters >= 80 && /^[a-f0-9]{64}$/.test(row.textHash ?? '')) {retrieved++;codes.push('T');}
    else if (row.state === 'unavailable' && row.textHash===null && row.characters===0) {
      failures.push(source.id);
      codes.push(row.httpStatus===403||row.httpStatus===401?'D':'X');
    }
    else return null;
  }
  if (retrieved !== p.textRetrieved || manual !== p.manualRefresh ||
      failures.length !== p.unavailable || retrieved+failures.length !== p.automatic) return null;
  const note=describe(retrieved,p.automatic,manual,failures);
  const receipt=[prefix,p.checkedAt,p.runId,p.commit,manifest,codes.join('')].join('|');
  return receipt.length<=400?{note,receipt}:null;
}

export function catalogueNote(...args:Parameters<typeof catalogueEvidence>) {
  return catalogueEvidence(...args)?.note??null;
}

// Keep v1 readers working. No body, arbitrary URL or response message crosses the boundary.
const prefix='Catalogue coverage v1';
const manifest=createHash('sha256').update(JSON.stringify(REGULATORY_SOURCES.map(s=>
  [s.id,officialSourceUrl(s),s.refreshMode==='manual']))).digest('hex');
type State='unavailable'|'denied'|'manual';
function gap(s:typeof REGULATORY_SOURCES[number],state:State) {
  return {id:s.id,title:s.title,agency:s.agency,url:officialSourceUrl(s),state};
}
export function catalogueHealth(report:HorizonReport|null, now=Date.now()){
  const missing={
    state:'unknown' as const,checkedAt:null,retrieved:null,automatic:null,
    gaps:REGULATORY_SOURCES.filter(s=>s.refreshMode==='manual').map(s=>gap(s,'manual'))
  };
  if(!report?.pipeline||report.collectionMode||!report.runId||!report.codeCommit)return missing;
  const entries=report.limitations.filter(v=>v.startsWith(prefix+'|'));
  const notes=report.limitations.filter(v=>v.startsWith('Catalogue text check · '));
  if(entries.length!==1||notes.length!==1)return missing;
  const parts=entries[0].split('|');
  const [,checkedAt,runId,commit,digest,codes]=parts;
  if(parts.length!==6||runId!==report.runId||commit!==report.codeCommit||digest!==manifest||
     codes.length!==REGULATORY_SOURCES.length||!/^[TXDM]+$/.test(codes)||
     !z.iso.datetime().safeParse(checkedAt).success)return missing;
  const age=Date.parse(report.generatedAt)-Date.parse(checkedAt);
  if(age<0||age>720000||Date.parse(checkedAt)>now)return missing;
  const gaps:ReturnType<typeof gap>[]=[];
  let retrieved=0,manual=0;
  for(const [i,s] of REGULATORY_SOURCES.entries()){
    const code=codes[i];
    if((s.refreshMode==='manual')!==(code==='M'))return missing;
    if(code==='T'){retrieved++;continue;}
    if(code==='M')manual++;
    gaps.push(gap(s,code==='M'?'manual':code==='D'?'denied':'unavailable'));
  }
  const automatic=codes.length-manual;
  const failures=gaps.filter(g=>g.state!=='manual').map(g=>g.id);
  if(notes[0]!==describe(retrieved,automatic,manual,failures))return missing;
  const state=now-Date.parse(checkedAt)>10800000?'stale' as const:
    failures.length?'partial' as const:'current' as const;
  return {state,checkedAt,retrieved,automatic,gaps};
}

function describe(retrieved:number,automatic:number,manual:number,failures:string[]){
  const description = 'Catalogue text check · '+retrieved+' of '+automatic+' automatic texts retrieved · '+manual+' manual.';
  const names = failures.slice(0,4).join(', ');
  const detail = failures.length ? ' Unavailable: '+names+(failures.length>4?' and '+(failures.length-4)+' more':'')+'.' : '';
  return description.length+detail.length <= 400 ? description+detail : description+' '+failures.length+' unavailable.';
}
