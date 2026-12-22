import {readFileSync,statSync} from 'node:fs';
import {evaluateExtraction} from '../lib/regulatory/extraction-evaluation';
try{
 const file=process.argv[2],info=statSync(file);
 if(!info.isFile()||info.size>16_000_000)throw Error();
 const result=evaluateExtraction(JSON.parse(readFileSync(file,'utf8')));
 console.log(JSON.stringify(result,null,2));
 if(!result.shown.meetsPointTarget||result.limited.length)process.exitCode=1;
}catch{
 console.error('Invalid labelled set. Check the sample format, unique anchors and document sizes.');
 process.exitCode=2;
}
