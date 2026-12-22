import {z} from 'zod';
import {applicationNation} from './instrument-series';
import {itemSchema, PUBLISHERS, rankItem, type HorizonItem} from './model';

const publishers = new Set<string>(PUBLISHERS.map(publisher => publisher.id));
export const horizonTopics = [...new Set(PUBLISHERS.flatMap(publisher => [...publisher.topics]))].sort();
const topics = new Set<string>(horizonTopics);
export const MAX_WATCHLISTS = 20;

const words = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function searchPhrases(search: string) {
  return [...new Set(search.split(',').map(words).filter(Boolean))];
}

export const wholesaleView=z.enum(['scottish-pharma-wholesale','scottish-medicines-only']);
type WholesaleView=z.infer<typeof wholesaleView>;
export const businessView=z.enum(['uk-digital-services','uk-retail','uk-manufacturing','uk-employment','uk-business-tax','international-medicines',...wholesaleView.options]);
export type BusinessView=z.infer<typeof businessView>;
export const businessLabels:Record<BusinessView,string>={
 'uk-digital-services':'Software and digital services · UK',
 'uk-retail':'Retail and consumer products · UK',
 'uk-manufacturing':'Manufacturing and product safety · UK',
 'uk-employment':'Employers and workplace safety · UK',
 'uk-business-tax':'Business tax and company reporting · UK',
 'international-medicines':'Medicines safety and supply · UK, EU and US',
 'scottish-pharma-wholesale':'Medicines and devices · Scotland',
 'scottish-medicines-only':'Medicines only · Scotland'
};
export function profileIncludesPublisher(view:BusinessView,id:string){
 return view==='international-medicines'||(id!=='us-fda'&&id!=='eu-ema');
}
export const watchlistFilters = z.object({
  siteView:businessView.optional(),
  publisher: z.string().refine(id => id === '' || publishers.has(id)),
  kind: z.union([z.literal(''), itemSchema.shape.kind]),
  topic: z.string().refine(id => id === '' || topics.has(id)),
  phrases: z.array(z.string().trim().min(1).max(80).transform(words).pipe(z.string().min(1).max(80))).max(8)
    .transform(values => [...new Set(values)]),
  updatedWithin: z.enum(['window', 'day', 'week']).default('window'),
  changedOnly: z.boolean(),
  onlyOpen: z.boolean(),
}).strict();

export type HorizonFilters = z.infer<typeof watchlistFilters>;
export type HorizonWatch = {id: string; name: string; version: number; filters: HorizonFilters; archived: boolean};

export function sameHorizonFilters(a: HorizonFilters, b: HorizonFilters) {
  return a.siteView === b.siteView && a.publisher === b.publisher && a.kind === b.kind && a.topic === b.topic &&
    a.updatedWithin === b.updatedWithin && a.changedOnly === b.changedOnly && a.onlyOpen === b.onlyOpen &&
    a.phrases.length === b.phrases.length && a.phrases.every((phrase,index)=>phrase===b.phrases[index]);
}

const edit = {id: z.uuid(), version: z.number().int().min(0).max(2_000_000_000)};
export const watchlistMutation = z.discriminatedUnion('action', [
  z.object({...edit, action: z.literal('save'), name: z.string().trim().min(2).max(80), filters: watchlistFilters}).strict(),
  z.object({...edit, action: z.literal('archive'), version: z.number().int().positive()}).strict(),
]);
export type WatchlistMutation = z.infer<typeof watchlistMutation>;

type PublicationText=Pick<HorizonItem,'title'|'summary'>;
// One normalisation per record across all watchlists. Weak keys let old reports expire.
const searchText=new WeakMap<PublicationText,{rawTitle:string;rawSummary:string;title:string;summary:string}>();
// Match whole words within one metadata field so short terms such as GMP stay precise.
export function matchingPhrase(item: Pick<HorizonItem,'title'|'summary'>, phrases: string[]) {
  let entry=searchText.get(item);
  if (!entry||entry.rawTitle!==item.title||entry.rawSummary!==item.summary) {
    entry={rawTitle:item.title,rawSummary:item.summary,title:' '+words(item.title)+' ',summary:' '+words(item.summary)+' '};
    searchText.set(item,entry);
  }
  const {title,summary}=entry;
  return phrases.find(phrase => title.includes(' '+phrase+' ') || summary.includes(' '+phrase+' '));
}

const medicinesTerms=['medicine','medicines','pharmaceutical','pharmaceuticals','controlled drug','controlled drugs','misuse of drugs','good distribution practice','wholesale dealer','wholesale dealers','cold chain','pharmacy','pharmacies'];
export function medicinesPublicationTerm(title:string,summary=''){return matchingPhrase({title,summary},medicinesTerms);}
export function otherNationMedicine(item:HorizonItem){
 if(!item.asMadeApplication||!medicinesPublicationTerm(item.title,item.summary))return null;
 const nation=applicationNation(item.asMadeApplication.wording);
 return nation&&nation!=='Scotland'?nation:null;
}
const weeklyDeviceTitle=/^field safety notices:\s*\d{1,2} (?:[a-z]+ )?to \d{1,2} (?:january|february|march|april|may|june|july|august|september|october|november|december) \d{4}$/i;
export function weeklyDeviceCircular(item:HorizonItem){
 return item.publisherIds.includes('mhra')&&item.documentType==='medical_safety_alert'&&
  item.path.startsWith('/drug-device-alerts/field-safety-notices-')&&weeklyDeviceTitle.test(item.title)&&
  /^list of field safety notices (?:from|for) [\d a-z]{5,72}\d{4}\.?$/i.test(item.summary)&&!medicinesPublicationTerm(item.title,item.summary);
}
export function scottishPharmaReason(item:HorizonItem,view:WholesaleView='scottish-pharma-wholesale'){
 if(view==='scottish-medicines-only'&&weeklyDeviceCircular(item))return null;
 if(otherNationMedicine(item))return null;
 if(item.publisherIds.includes('mhra')&&item.path.startsWith('/drug-safety-update/'))return 'MHRA Drug Safety Update';
 if(item.publisherIds.includes('mhra')&&item.kind==='Safety alert')return 'MHRA safety alert';
 if(!item.publisherIds.some(id=>['mhra','home-office','dhsc','ukhsa','hse','uksi','ssi'].includes(id)))return null;
 const phrase=matchingPhrase(item,medicinesTerms);
 return phrase?'Matched “'+phrase+'” in a selected official source':null;
}
const sectorSignals={
 'uk-digital-services':{publishers:['dsit','cma','business-trade'],terms:['digital services','software','cyber security','cybersecurity','personal data','artificial intelligence','online platforms','data protection','digital markets']},
 'uk-retail':{publishers:['cma','product-safety','business-trade'],terms:['consumer','consumers','retail','retailers','product recall','product safety','online marketplace','online marketplaces','consumer protection']},
 'uk-manufacturing':{publishers:['hse','product-safety','environment-agency','defra','business-trade'],terms:['manufacturing','manufacturers','machinery','industrial emissions','product safety','work equipment','product recall','industrial waste']},
 'uk-employment':{publishers:['hse','dwp','hmrc','home-office','business-trade'],terms:['employer','employers','workers','workplace','employment','payroll','right to work','minimum wage']},
 'uk-business-tax':{publishers:['hmrc','companies-house'],terms:['corporation tax','vat','company accounts','annual accounts','confirmation statement','payroll','making tax digital','companies house']}
};
export function businessViewReason(item:HorizonItem,view:BusinessView){
 if(view==='scottish-medicines-only'||view==='scottish-pharma-wholesale')return scottishPharmaReason(item,view);
 if(view==='international-medicines'){
  if(item.publisherIds.includes('eu-ema')&&item.kind==='Medicine shortage')return 'European Medicines Agency human medicine shortage';
  if(item.publisherIds.includes('us-fda')&&item.path.startsWith('/us-fda/drug-'))return 'US FDA drug enforcement notice';
  if(item.publisherIds.includes('mhra')&&(item.path.startsWith('/drug-safety-update/')||item.kind==='Safety alert'))return 'MHRA medicines and healthcare safety publication';
  if(item.publisherIds.some(id=>['mhra','dhsc','home-office','ukhsa','uksi','ssi','wsi','nisr'].includes(id))){
   const term=matchingPhrase(item,[...medicinesTerms,'good manufacturing practice','medicine shortage','drug recall']);
   if(term)return 'Medicines publication matching “'+term+'”';
  }
  return null;
 }
 const {publishers,terms}=sectorSignals[view];
 if(!item.publisherIds.some(id=>publishers.includes(id)||['uksi','ssi','wsi','nisr'].includes(id)))return null;
 const match=matchingPhrase(item,terms);
 return match?'Matched “'+match+'” in the title or summary':null;
}
export function matchesHorizonView(item: HorizonItem, filters: HorizonFilters, generatedAt: string, hasDecision: boolean) {
  if(filters.siteView&&!businessViewReason(item,filters.siteView))return false;
  if (filters.publisher && !item.publisherIds.includes(filters.publisher)) return false;
  if (filters.kind && item.kind !== filters.kind) return false;
  if (filters.topic && !rankItem(item, [filters.topic]).suggested) return false;
  if (filters.onlyOpen && hasDecision) return false;
  if (filters.updatedWithin !== 'window') {
    const days = filters.updatedWithin === 'day' ? 1 : 7;
    if (Date.parse(item.updatedAt) < Date.parse(generatedAt) - days * 86400000) return false;
  }
  if (filters.changedOnly && (item.observedAt !== generatedAt ||
    (item.discovery !== 'FIRST_SEEN' && item.discovery !== 'METADATA_UPDATED'))) return false;
  return !filters.phrases.length || Boolean(matchingPhrase(item, filters.phrases));
}

export const emptyHorizonView: HorizonFilters = {
  publisher:'', kind:'', topic:'', phrases:[], updatedWithin:'window', changedOnly:false, onlyOpen:false,
};
