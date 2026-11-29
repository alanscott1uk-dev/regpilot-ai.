import {z} from 'zod';
import {providerReader} from '../connectors/bounded-http';

export const marketSectors={
 digital:{name:'Software and digital services',agency:'federal-trade-commission',agencyName:'Federal Trade Commission',references:['uk-ukpga-2023-50','uk-uksi-2018-506','eu-reg-2022-2065','eu-reg-2023-2854']},
 retail:{name:'Retail and consumer products',agency:'consumer-product-safety-commission',agencyName:'Consumer Product Safety Commission',references:['uk-ukpga-2015-15','uk-uksi-2013-3134','eu-dir-2011-83','eu-dir-2019-771']},
 manufacturing:{name:'Manufacturing and industrial operations',agency:'environmental-protection-agency',agencyName:'Environmental Protection Agency',references:['uk-uksi-1998-2306','uk-ukpga-1990-43','eu-dir-2010-75','eu-dir-2008-98']},
 employment:{name:'Employment and workplace safety',agency:'occupational-safety-and-health-administration',agencyName:'Occupational Safety and Health Administration',references:['uk-ukpga-1974-37','uk-ukpga-1996-18','eu-dir-2019-1937']},
 finance:{name:'Financial services',agency:'securities-and-exchange-commission',agencyName:'Securities and Exchange Commission',references:['uk-uksi-2017-692','uk-uksi-2017-752','eu-dir-2014-65','eu-reg-2014-596']}
} as const;
export type MarketSector=keyof typeof marketSectors;
const notice=z.object({document_number:z.string().regex(/^[a-z0-9-]{3,32}$/i),publication_date:z.iso.date(),title:z.string().trim().min(1).max(3000),html_url:z.url(),type:z.string().min(1).max(100),agencies:z.array(z.object({slug:z.string().nullable().optional()}))});
export async function federalRegisterSample(sector:MarketSector,day:string,fetcher:typeof fetch=fetch){
 const agency=marketSectors[sector].agency;
 const end=z.iso.date().parse(day),start=new Date(Date.parse(end)-29*86400000).toISOString().slice(0,10);
 const params=new URLSearchParams({per_page:'10',order:'newest','conditions[publication_date][gte]':start,'conditions[publication_date][lte]':end,'conditions[agencies][]':agency});
 for(const field of ['document_number','publication_date','title','html_url','type','agencies'])params.append('fields[]',field);
 const url='https://www.federalregister.gov/api/v1/documents.json?'+params;
 const response=await providerReader(fetcher,{},10000)(url);
 const result=z.object({count:z.number().int().nonnegative(),results:z.array(notice).max(10)}).parse(response?.body);
 if(result.results.length!==Math.min(result.count,10))throw Error('Incomplete Federal Register sample');
 const ids=new Set<string>();
 const rows=result.results.map(row=>{
  const target=new URL(row.html_url),parts=target.pathname.split('/');
  if(target.origin!=='https://www.federalregister.gov'||target.username||target.password||target.search||target.hash||
   parts[1]!=='documents'||parts.slice(2,5).join('-')!==row.publication_date||parts[5]!==row.document_number||
   row.publication_date<start||row.publication_date>end||ids.has(row.document_number)||!row.agencies.some(a=>a.slug===agency))
   throw Error('Federal Register record does not match this sample');
  ids.add(row.document_number);
  return {number:row.document_number,day:row.publication_date,title:row.title,url:target.href,type:row.type};
 });
 return {url,start,end,count:result.count,rows};
}
