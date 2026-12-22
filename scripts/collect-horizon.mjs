import {mkdir,writeFile,readFile,stat} from 'node:fs/promises';
import * as module from '../lib/horizon/collector.ts';
import * as model from '../lib/horizon/model.ts';
const {collectHorizon,boundedJson}=module.default||module,{PUBLIC_HORIZON_URL,MAX_REPORT_BYTES}=model.default||model;
import * as check from '../lib/horizon/text-check.ts';
const {catalogueNote}=check.default||check;
let previous=null;try{previous=await boundedJson(PUBLIC_HORIZON_URL,fetch,MAX_REPORT_BYTES);}catch{}
const report=await collectHorizon(previous,fetch,new Date(),{codeCommit:process.env.REGPILOT_VERIFIED_CODE_SHA||process.env.GITHUB_SHA||null,runId:process.env.GITHUB_RUN_ID||null});
// Discovery can succeed when the separate official-text step fails.
let note=null;
try {
 const path='artifacts/official-source-probe.json';
 if((await stat(path)).size<=1_000_000)note=catalogueNote(JSON.parse(await readFile(path,'utf8')),report);
} catch { /* Missing probe evidence stays unknown. */ }
if(note)report.limitations.push(note);
else console.warn('No matching catalogue text check for this collection');
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/horizon.json',JSON.stringify(report)+'\n',{mode:0o600});
const unavailable=report.feeds.filter(f=>f.state==='unavailable').length,limited=report.feeds.filter(f=>f.state==='limited').length;
console.log(JSON.stringify({publishers:report.feeds.length,unavailable,limited,publications:report.items.length,previousAvailable:report.previousAvailable,requests:report.pipeline.requests,retries:report.pipeline.retries,feeds:report.feeds}));
if(process.env.GITHUB_STEP_SUMMARY)await writeFile(process.env.GITHUB_STEP_SUMMARY,`\n### Horizon discovery\n\n${report.items.length} publication records across ${report.feeds.length} selected publishers in ${report.pipeline.requests} reads (${report.pipeline.retries} retries). ${unavailable} feeds unavailable; ${limited} returned limited results. Metadata discovery is not a legal decision.\n`,{flag:'a'});
if(unavailable)process.exitCode=1;
