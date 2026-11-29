import {z} from 'zod';

const document=z.object({id:z.string().min(1),title:z.string(),url:z.string(),date:z.string(),detail:z.string()});
const observation=z.object({format:z.literal('regpilot-market-source-v1'),market:z.enum(['UK','EU','US']),
 sector:z.string(),checkedAt:z.iso.datetime(),start:z.iso.date(),end:z.iso.date(),selection:z.string(),source:z.url(),
 total:z.number().int().nonnegative().nullable(),more:z.boolean(),records:z.array(document).max(10)});
const envelope=z.object({sample:observation,sha256:z.string().regex(/^[a-f0-9]{64}$/)});
type Observation=z.infer<typeof observation>;
type Sample=Pick<Observation,'records'|'market'|'sector'|'checkedAt'|'selection'>;

export async function compareMarketReceipts(raw:string,current:Sample){
 const input:unknown=JSON.parse(raw);
 const receipt=envelope.safeParse(input);
 if(!receipt.success)throw Error('Choose a RegPilot market source evidence file.');
 const {sample,sha256}=receipt.data;
 const bytes=new TextEncoder().encode(JSON.stringify((input as {sample:unknown}).sample));
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 if(digest!==sha256)throw Error('The saved sample differs from its recorded digest.');
 if(sample.market!==current.market||sample.sector!==current.sector||sample.selection!==current.selection)
  throw Error('Choose a sample for the same market, business activity and source selection.');
 if(Date.parse(sample.checkedAt)>Date.parse(current.checkedAt))throw Error('The saved reading is newer than the displayed reading.');
 const previous=new Map(sample.records.map(item=>[item.id,item]));
 const latest=new Map(current.records.map(item=>[item.id,item]));
 if(previous.size!==sample.records.length||latest.size!==current.records.length)throw Error('A sample contains duplicate document identifiers.');
 const added=current.records.filter(r=>!previous.has(r.id)),left=sample.records.filter(r=>!latest.has(r.id));
 const changed=current.records.flatMap(row=>{
  const before=previous.get(row.id);
  if(!before)return [];
  const fields=(['title','date','detail','url'] as const).filter(field=>before[field]!==row[field]);
  return fields.length?[{row,before,fields}]:[];
 });
 return {at:sample.checkedAt,added,left,changed,unchanged:current.records.length-added.length-changed.length};
}
