import {readFileSync,statSync} from 'node:fs';
import {draftReview} from '../lib/regulatory/draft-review';
const file=process.argv[2];
if(!file||!statSync(file).isFile()||statSync(file).size>16_000_000)throw Error('Supply a local labelled JSON array under 16 MB');
try{
 const result=draftReview(JSON.parse(readFileSync(file,'utf8')));
 console.log(JSON.stringify(result,null,2));
 if(result.falseAcceptances.length||result.falseRejections.length)process.exitCode=1;
}catch{
 console.error('Invalid draft evaluation file. Check the input schema and one proposal per row.');
 process.exitCode=2;
}
