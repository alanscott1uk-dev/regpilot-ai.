import {marketSample,type SampleMarket} from '../../../lib/server/market-source-sample';
import {ukMarketPublishers} from '../../../lib/horizon/market-publications';
import {getProfile} from '../../../lib/audit-catalogue/catalogue';
import {marketSectors,type MarketSector} from '../../../lib/horizon/market-sources';
import {routeMarketPublications} from '../../../lib/horizon/market-routing';
import CompareReadings from './compare';
import css from '../../integration-directory/directory.module.css';

export const dynamic='force-dynamic';
export const metadata={title:'Market sources · RegPilot'};

export default async function Markets({searchParams}:{searchParams:Promise<{sector?:string;market?:string;topics?:string}>}){
 const query=await searchParams;
 const sector=query.sector&&Object.hasOwn(marketSectors,query.sector)?query.sector as MarketSector:'digital';
 const market:SampleMarket=query.market==='EU'||query.market==='US'?query.market:'UK';
 const selection=marketSectors[sector];
 const references=selection.references.map(getProfile).filter(p=>p?.source===(market==='EU'?'eu':'uk'));
 const result=await marketSample(sector,market).catch(()=>null),sample=result?.sample;
 const topics=typeof query.topics==='string'?query.topics.trim():'';
 let routing:Map<string,string|null>|null=null,topicError='';
 if(topics&&sample){
  try{if(topics.length>700)throw Error('Enter up to 700 characters of alert topics.');
   routing=new Map(routeMarketPublications(sample.records,topics).map(d=>[d.id,d.phrase]));}
  catch(e){topicError=e instanceof Error?e.message:'Invalid alert topics.';}
 }
 const heading=market==='EU'?'EU documents citing selected instruments':(market==='UK'?ukMarketPublishers[sector].name:selection.agencyName)+' publications';
 const official=market==='EU'?'https://eur-lex.europa.eu/':market==='UK'?'https://www.gov.uk/government/organisations/'+ukMarketPublishers[sector].slug:'https://www.federalregister.gov/agencies/'+selection.agency;
 return <main className={css.main}><nav className={css.nav}><a href="/horizon">Regulatory feed</a><a href="/team/evaluations/territories#market-routing">Review alert accuracy</a><a href="/audit-programmes/frameworks">Framework catalogue</a></nav>
 <header className={css.header}><h1>Regulatory sources by market</h1><p>Choose the activity and market your organisation needs to review.</p></header>
 <form className={css.form}><label>Business activity<select name="sector" defaultValue={sector}>{Object.entries(marketSectors).map(([key,s])=><option key={key} value={key}>{s.name}</option>)}</select></label>
 <label>Market<select name="market" defaultValue={market}><option value="UK">United Kingdom</option><option value="EU">European Union</option><option value="US">United States</option></select></label><label>Alert topics (optional)<input name="topics" defaultValue={topics} maxLength={700} placeholder="Separate topics with commas"/></label><button>Show sources</button></form>
 <section className={css.panel}><h2>{heading}</h2>
 {sample?<><p>{sample.selection} {sample.start} to {sample.end}.</p>
 <p>{sample.total===null?(sample.more?'Showing the 10 most recent matching documents.':sample.records.length+' matching documents.'):'Showing '+sample.records.length+' of '+sample.total+' publications.'} Checked {sample.checkedAt.slice(0,16).replace('T',' ')} UTC.</p>
 {topicError&&<p role="alert">{topicError}</p>}
 {routing&&<p>{[...routing.values()].filter(Boolean).length} of {sample.records.length} publications matched at least one alert topic in the title or source detail.</p>}
 <ul>{sample.records.map(row=><li key={row.id}><a href={row.url}>{row.title}</a>{routing&&<p>{routing.get(row.id)?'Alert matched “'+routing.get(row.id)+'”':'No topic match'}</p>}<p>{row.date} · {market==='EU'?'Cites ':''}{row.detail}{market!=='UK'&&' · '+row.id}</p></li>)}</ul>
 <a href={sample.source}>View the official source data</a> · <a href={'/api/horizon/markets?'+new URLSearchParams({market,sector,sha256:result!.sha256})}>Download source evidence</a>
 <CompareReadings key={result!.sha256} current={sample}/></>:<p>The official source sample is unavailable. <a href={official}>Open the publisher</a></p>}</section>
 {market!=='US'&& <section className={css.panel}><h2>Selected {market} instruments</h2><p>Open the indexed provisions and check the official text for scope and amendments.</p>
 <ul>{references.map(p=>p&&<li key={p.id}><a href={'/audit-programmes/frameworks/'+p.id}>{p.name}</a> · {p.count} indexed provisions · <a href={p.url}>Official text</a></li>)}</ul></section>}</main>;
}
