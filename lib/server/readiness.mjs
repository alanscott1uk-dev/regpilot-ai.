/** Safe, data-free readiness evaluator. Every component must be independently checked. */
export function evaluateReadiness({database, workspace, monitoring, requireMonitoring=false}) {
 const problems=[];
 if(database!=='healthy')problems.push('DATABASE_UNAVAILABLE');
 if(workspace!==true)problems.push('WORKSPACE_UNCONFIGURED');
 if(requireMonitoring && !['healthy','running'].includes(monitoring))problems.push('MONITORING_UNHEALTHY');
 return {ready:problems.length===0,database:database==='healthy'?'healthy':'unavailable',
   monitoring:['healthy','running'].includes(monitoring)?monitoring:'unverified',
   problems};
}
