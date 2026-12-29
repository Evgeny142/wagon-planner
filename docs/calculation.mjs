// Both passes use a single input snapshot. Publish neither until both succeed.
export async function calculateSnapshot(calculate,s,previous,counts,current){
  const run=holds=>calculate([s.dispatch,s.report,s.selected,s.mappings,s.reviewed,holds,s.completed,s.history,counts]);
  let holds=s.holds;
  let result=await run(holds);
  if(!current()||!result)return null;
  if(previous){
    const done=new Set(previous.rows.filter(r=>r.state==='complete').map(r=>r.id));
    const lost=result.rows.filter(r=>done.has(r.id)&&r.state!=='complete'&&!holds.includes(r.id));
    if(lost.length){
      holds=holds.concat(lost.map(r=>r.id));
      result=await run(holds);
      if(!current()||!result)return null;
    }
  }
  return {result,holds:new Set(holds)};
}
