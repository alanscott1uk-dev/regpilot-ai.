import type {LossInputs} from './risk-loss';

// Hold the reviewed event frequency fixed and vary the per-event loss assumption.
export function groupSeverityCases(rows:{covered:boolean;annualTreatmentCostGbp:number|null;riskLines:{inputs:LossInputs|null}[]|null}[],scopeComplete:boolean){
 if(!scopeComplete||!rows.length||rows.some(r=>!r.covered||!r.riskLines?.length||r.riskLines.some(l=>!l.inputs)))return null;
 const inputs=rows.flatMap(row=>row.riskLines!.map(line=>line.inputs!));
 const costKnown=rows.every(r=>r.annualTreatmentCostGbp!==null)&&inputs.every(input=>input.after!==null);
 const cost=rows.reduce((sum,row)=>sum+(row.annualTreatmentCostGbp??0),0);
 return (['low','likely','high'] as const).map(severity=>({
  severity,baseline:Math.round(inputs.reduce((sum,c)=>sum+c.before.eventsPerYear*c.before[severity],0)),
  afterTreatmentAndCost:costKnown?Math.round(cost+inputs.reduce((sum,c)=>sum+c.after!.eventsPerYear*c.after![severity],0)):null
 }));
}
