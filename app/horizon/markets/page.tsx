import {unstable_cache} from 'next/cache';
import {getProfile} from '../../../lib/audit-catalogue/catalogue';
import {federalRegisterSample,marketSectors,type MarketSector} from '../../../lib/horizon/market-sources';
import css from '../../integration-directory/directory.module.css';

export const dynamic='force-dynamic';
export const metadata={title:'Market sources · RegPilot'};
const cached=unstable_cache((sector:MarketSector,day:string)=>federalRegisterSample(sector,day),['market-federal-register-v1'],{revalidate:3600});

export default async function Markets({searchParams}:{searchParams:Promise<{sector?:string;market?:string}>}){
 const query=await searchParams;
 const sector=query.sector&&Object.hasOwn(marketSectors,query.sector)?query.sector as MarketSector:'digital';
 const market=['UK','EU','US'].includes(query.market??'')?query.market:'UK';
 const selection=marketSectors[sector];
 const references=selection.references.map(getProfile).filter(p=>p?.source===(market==='EU'?'eu':'uk'));
 const sample=market==='US'?await cached(sector,new Date().toISOString().slice(0,10)).catch(()=>null):null;
 return <main className={css.main}><nav className={css.nav}><a href="/horizon">Regulatory feed</a><a href="/audit-programmes/frameworks">Framework catalogue</a></nav>
 <header className={css.header}><h1>Regulatory sources by market</h1><p>Choose the activity and market your organisation needs to review.</p></header>
 <form className={css.form}><label>Business activity<select name="sector" defaultValue={sector}>{Object.entries(marketSectors).map(([key,s])=><option key={key} value={key}>{s.name}</option>)}</select></label>
 <label>Market<select name="market" defaultValue={market}><option value="UK">United Kingdom</option><option value="EU">European Union</option><option value="US">United States</option></select></label><button>Show sources</button></form>
 {market==='US'?<section className={css.panel}><h2>{selection.agencyName} publications</h2>
 {sample?<><p>{sample.count} Federal Register publications from {sample.start} through {sample.end}. Showing the latest {sample.rows.length} from this agency.</p>
 <ul>{sample.rows.map(row=><li key={row.number}><a href={row.url}>{row.title}</a><p>{row.day} · {row.type} · {row.number}</p></li>)}</ul><a href={sample.url}>View the official source data</a></>:<p>The Federal Register sample is unavailable. <a href={'https://www.federalregister.gov/agencies/'+selection.agency}>Open the agency’s official publications</a></p>}</section>:
 <section className={css.panel}><h2>Selected {market} instruments</h2><p>Open the indexed provisions and check the official text for scope and amendments.</p>
 <ul>{references.map(p=>p&&<li key={p.id}><a href={'/audit-programmes/frameworks/'+p.id}>{p.name}</a> · {p.count} indexed provisions · <a href={p.url}>Official text</a></li>)}</ul></section>}</main>;
}
