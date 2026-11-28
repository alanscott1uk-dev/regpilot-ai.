'use client';
import {useEffect,useRef,useState} from 'react';
import {compareMarketReceipts} from '../../../lib/horizon/market-changes';

export default function CompareReadings({current}:{current:Parameters<typeof compareMarketReceipts>[1]}){
 const [result,setResult]=useState<Awaited<ReturnType<typeof compareMarketReceipts>>|null>(null);
 const [message,report]=useState('');
 const request=useRef(0);
 const [ready,setReady]=useState(false);
 useEffect(()=>{setReady(true);},[]);
 async function compare(file?:File){
  const sequence=++request.current;
  setResult(null); report('');
  if(!file)return;
  try{
   if(file.size>512*1024)throw Error('Choose a source evidence file under 512 KB.');
   const difference=await compareMarketReceipts(await file.text(),current);
   if(sequence===request.current)setResult(difference);
  }catch(e){if(sequence===request.current)report(e instanceof SyntaxError?'The selected file is not valid JSON.':e instanceof Error?e.message:'Could not compare readings.');}
 }
 return <details><summary>Compare with a saved reading</summary>
 <p>Compare the documents in two dated samples. A document can leave the sample as newer publications appear.</p>
 <label>Earlier source evidence <input type="file" disabled={!ready} accept=".json,application/json" onChange={e=>void compare(e.target.files?.[0])}/></label>
 <div aria-live="polite">{message&&<p>{message}</p>}{result&&<>
 <p>{result.at} to {current.checkedAt} · {result.added.length} newly observed · {result.changed.length} updated · {result.left.length} left the sample · {result.unchanged} unchanged</p>
 {!!result.added.length&&<><h3>Newly observed</h3><ul>{result.added.map(r=><li key={r.id}>{r.title} · {r.date}</li>)}</ul></>}
 {!!result.changed.length&&<><h3>Updated documents</h3><ul>{result.changed.map(({row,before,fields})=><li key={row.id}>{row.title}<ul>{fields.map(field=><li key={field}>{field} · {before[field]} → {row[field]}</li>)}</ul></li>)}</ul></>}
 {!!result.left.length&&<><h3>Left the displayed sample</h3><ul>{result.left.map(r=><li key={r.id}>{r.title} · {r.date}</li>)}</ul></>}
 </>}</div></details>;
}
