const day=86400000,week=7*day;
const date=(time:number)=>new Date(time).toISOString().slice(0,10);
type Work={createdAt:Date;completedAt:Date|null;dueDate:Date;status:string};
const average=(values:number[])=>values.reduce((sum,v)=>sum+v,0)/values.length;

// Each one-week replay sees only its own four prior weeks. The final four weeks
// also train the forward scenario, so report replay errors rather than accuracy.
export function weeklyEstimate(values:number[]){
  if(values.length!==8||values.some(n=>!Number.isSafeInteger(n)||n<0))throw Error('Eight weekly counts required');
  const errors=values.slice(4).map((n,i)=>Math.abs(n-average(values.slice(i,i+4))));
  const persistence=values.slice(4).map((n,i)=>Math.abs(n-values[i+3]));
  return {rate:average(values.slice(4)),meanError:average(errors),lastWeekError:average(persistence)};
}

export function capacitySummary(rows:Work[],now:number){
  const today=Date.parse(date(now)+'T00:00:00Z'),start=today-8*week;
  const arrivals=Array<number>(8).fill(0),closures=Array<number>(8).fill(0),due=Array<number>(4).fill(0);
  let overdue=0,open=0,invalid=0,oldest=Infinity;
  const record=(series:number[],time:number)=>{
    if(time>=start&&time<today)series[Math.floor((time-start)/week)]++;
  };
  for(const row of rows){
    const created=+row.createdAt;
    oldest=Math.min(oldest,created);
    record(arrivals,created);
    if(created>now||!Number.isFinite(created))invalid++;
    if(row.status==='COMPLETE'){
      if(!row.completedAt||+row.completedAt<created||+row.completedAt>now||!Number.isFinite(+row.completedAt))invalid++;
      else record(closures,+row.completedAt);
    }else{
      if(row.completedAt||!Number.isFinite(+row.dueDate))invalid++;
      open++;
      const i=Math.floor((+row.dueDate-today)/week);
      if(i<0)overdue++;
      else if(i<4)due[i]++;
    }
  }
  const reason=invalid?'Task dates are incomplete or inconsistent. Check the workspace history.':
    oldest>start?'Eight full weeks of task history are needed.':
    arrivals.filter(n=>n>0).length<4||closures.filter(n=>n>0).length<4?
      'Activity is sparse. At least four weeks with new tasks and four with completions are needed.':null;
  return {
    asOf:new Date(now).toISOString(),open,overdue,reason,
    periods:due.map((count,i)=>({end:date(today+(i+1)*week-day),due:count})),
    history:arrivals.map((n,i)=>({end:date(start+(i+1)*week-day),arrivals:n,closures:closures[i]})),
    estimate:reason?null:{arrivals:weeklyEstimate(arrivals),closures:weeklyEstimate(closures)}
  };
}
export type Capacity=ReturnType<typeof capacitySummary>;

// Existing work gets first claim on capacity. A shortfall is a lower bound at
// week end, not a prediction that an individual task will miss its deadline.
export function scenario(data:Capacity,slots:number){
  if(!Number.isSafeInteger(slots)||slots<0||slots>10000)throw Error('Invalid weekly capacity');
  let due=data.overdue,backlog=data.open,minimum=0;
  const weeks=data.periods.map((p,i)=>{
    due+=p.due;
    minimum=Math.max(minimum,Math.ceil(due/(i+1)));
    if(data.estimate)backlog=Math.max(0,backlog+data.estimate.arrivals.rate-slots);
    return {...p,cumulative:due,available:slots*(i+1),shortfall:Math.max(0,due-slots*(i+1)),
      projected:data.estimate?Math.ceil(backlog):null};
  });
  return {weeks,minimum};
}
