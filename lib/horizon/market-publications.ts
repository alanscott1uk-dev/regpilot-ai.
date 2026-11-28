import {z} from 'zod';
import {getProfile} from '../audit-catalogue/catalogue';
import {providerReader} from '../connectors/bounded-http';
import {govPublicationQuery} from './collector';
import {marketSectors,type MarketSector} from './market-sources';
import {horizonPath} from './model';

export const ukMarketPublishers:Record<MarketSector,{slug:string;name:string}>={
 digital:{slug:'department-for-science-innovation-and-technology',name:'Department for Science, Innovation and Technology'},
 retail:{slug:'office-for-product-safety-and-standards',name:'Office for Product Safety and Standards'},
 manufacturing:{slug:'environment-agency',name:'Environment Agency'},
 employment:{slug:'health-and-safety-executive',name:'Health and Safety Executive'},
 finance:{slug:'hm-treasury',name:'HM Treasury'}
};

const windowStart=(end:string,days:number)=>new Date(Date.parse(z.iso.date().parse(end))-(days-1)*86400000).toISOString().slice(0,10);
const ukRow=z.object({link:horizonPath,title:z.string().trim().min(1).max(3000),public_timestamp:z.iso.datetime({offset:true}),
 organisations:z.array(z.object({slug:z.string()}))});
export async function ukMarketSample(sector:MarketSector,day:string,fetcher:typeof fetch=fetch){
 const publisher=ukMarketPublishers[sector],start=windowStart(day,30);
 const url=govPublicationQuery(publisher.slug,start,day+'T23:59:59Z',0,10);
 const response=await providerReader(fetcher,{},12000)(url);
 const result=z.object({total:z.number().int().nonnegative(),results:z.array(ukRow).max(10)}).parse(response?.body);
 if(result.results.length!==Math.min(10,result.total))throw Error('Incomplete UK publisher sample');
 const seen=new Set<string>();
 const rows=result.results.map(row=>{
  const date=new Date(row.public_timestamp).toISOString().slice(0,10);
  if(seen.has(row.link)||date<start||date>day||!row.organisations.some(org=>org.slug===publisher.slug))
   throw Error('Invalid UK publisher record');
  seen.add(row.link);
  return {title:row.title,url:'https://www.gov.uk'+row.link,date};
 });
 return {rows,url,start,end:day,total:result.total,publisher:publisher.name};
}

const literal=z.object({type:z.literal('literal'),value:z.string().min(1)});
const binding=z.object({celex:literal,date:literal.extend({datatype:z.literal('http://www.w3.org/2001/XMLSchema#date')}),label:literal,cited:literal});
const cellar='https://publications.europa.eu/webapi/rdf/sparql';
export async function euMarketSample(sector:MarketSector,day:string,fetcher:typeof fetch=fetch){
 const start=windowStart(day,90),instruments=new Map<string,string>();
 for(const id of marketSectors[sector].references){
  const profile=getProfile(id);
  if(profile?.source!=='eu')continue;
  const ref=/^(reg|dir)\/(\d{4})\/(\d{1,4})$/.exec(profile.label);
  if(!ref)throw Error('Missing EU instrument identifier');
  instruments.set('3'+ref[2]+(ref[1]==='reg'?'R':'L')+ref[3].padStart(4,'0'),profile.name);
 }
 if(!instruments.size)throw Error('No EU instrument selected');
 const values=[...instruments.keys()].map(key=>'"'+key+'"^^xsd:string').join(' ');
 const query=`PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?celex ?date (MIN(STR(?title)) AS ?label) (GROUP_CONCAT(DISTINCT STR(?basis); separator=" ") AS ?cited) WHERE {
 VALUES ?basis { ${values} }
 ?base cdm:resource_legal_id_celex ?basis .
 ?w cdm:work_cites_work ?base ; cdm:resource_legal_id_celex ?celex ; cdm:work_date_document ?date .
 FILTER (?date >= "${start}"^^xsd:date && ?date <= "${day}"^^xsd:date)
 ?en cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title .
 FILTER (LANGMATCHES(LANG(?title),"en"))
} GROUP BY ?celex ?date ORDER BY DESC(?date) ?celex LIMIT 11`;
 const url=cellar+'?'+new URLSearchParams({query,format:'application/sparql-results+json'});
 const response=await providerReader(fetcher,{Accept:'application/sparql-results+json'},20000)(url);
 if(response?.headers.get('x-sql-state')&&response.headers.get('x-sql-state')!=='00000')throw Error('Incomplete EU source response');
 const result=z.object({head:z.object({vars:z.array(z.string())}),results:z.object({bindings:z.array(binding).max(11)})}).parse(response?.body);
 if(!['celex','date','label','cited'].every(name=>result.head.vars.includes(name)))throw Error('Incomplete EU query fields');
 const seen=new Set<string>();
 const rows=result.results.bindings.map(record=>{
  const number=record.celex.value,date=z.iso.date().parse(record.date.value),title=record.label.value.trim();
  const cited=record.cited.value.split(/\s+/).map(key=>instruments.get(key));
  if(!/^[0-9][0-9A-Z_().\/-]{4,64}$/i.test(number)||seen.has(number)||!title||title.length>15000||date<start||date>day||cited.some(name=>!name))
   throw Error('Invalid EU citation record');
  seen.add(number);
  return {number,date,title,cited:cited.join(' · '),url:'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:'+encodeURIComponent(number)};
 });
 return {rows:rows.slice(0,10),more:rows.length>10,url,start,end:day};
}
