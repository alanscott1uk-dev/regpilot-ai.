import {groundSemanticOutput,type SemanticInput} from './semantic';
export type LabelledDraft={input:SemanticInput;output:unknown;expected:'retain'|'withhold'};
// Score one proposed duty per record. Invalid test cases cannot improve the rejection count.
export function draftReview(cases:LabelledDraft[]){
 if(!Array.isArray(cases)||!cases.length||cases.length>2000)throw Error('Supply 1 to 2,000 labelled examples');
 let retained=0,withheld=0;
 const falseAcceptances:number[]=[],falseRejections:number[]=[];
 for(const [i,c] of cases.entries()){
  if(!['retain','withhold'].includes(c?.expected))throw Error('Missing label at row '+(i+1));
  const result=groundSemanticOutput(c.output,c.input);
  if(result.grounding?.proposed!==1)throw Error('Supply one draft per row. Check row '+(i+1));
  if(result.candidates.length){
   retained++;
   if(c.expected==='withhold')falseAcceptances.push(i+1);
  }else{
   withheld++;
   if(c.expected==='retain')falseRejections.push(i+1);
  }
 }
 return {cases:cases.length,retained,withheld,falseAcceptances,falseRejections};
}
