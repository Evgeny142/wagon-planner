import {key,directionKey,fractionKey} from './rules.mjs?v=22';
import {priorGroups} from './groups.mjs?v=22';

// A row stays in its dispatch position. Only whole PDF groups move.
// In particular an occupied destination must accept the returning group.
function family(o){
  return JSON.stringify([key(o.request),key(o.order),directionKey(o.destination),fractionKey(o.fraction),key(o.kind)]);
}
export function exchangeMenus(orders,plan){
  const menus=new Map();
  if(!plan)return menus;
  const buckets=new Map(),placed=new Map(),blocked=new Set();
  for(const g of plan.resolved){
    if(placed.has(g.chosen))blocked.add(g.chosen);
    placed.set(g.chosen,g);
  }
  for(const r of plan.rows)if(r.issues.length)blocked.add(r.id);
  for(const o of orders){
    const g=placed.get(o.id);
    if(blocked.has(o.id)||g&&!g.wholeTargets.includes(o.id))continue;
    const k=family(o);
    if(!buckets.has(k))buckets.set(k,[]);
    buckets.get(k).push(o);
  }
  for(const rows of buckets.values()){
    if(rows.length<2)continue;
    const groups=rows.map(o=>placed.get(o.id)).filter(Boolean)
      .sort((a,b)=>a.direction.localeCompare(b.direction,'ru',{numeric:true}));
    for(const o of rows){
      const current=placed.get(o.id);
      const choices=groups.filter(g=>g.wholeTargets.includes(o.id)&&(!current||current.wholeTargets.includes(g.chosen)));
      if(!choices.some(g=>g!==current)&&!current?.manual)continue;
      menus.set(o.id,{current,choices,rows:rows.map(r=>r.id)});
    }
  }
  return menus;
}

// Remember the original row of each exchanged group. Returning a chain to
// automatic mode must release both ends, but leave unrelated swaps alone.
export function changeGroup(menu,row,group,plan,manual,original){
  const mappings={...manual},origins={...original},matches={...plan.matches};
  const {current,choices,rows}=menu;
  if(group){
    const next=choices.find(g=>g.id===group);
    if(!next||next===current)return null;
    const place=(g,target)=>{
      origins[g.id]??=g.chosen;
      mappings[g.id]=target;
      delete matches[g.id];
    };
    place(next,row);
    if(current)place(current,next.chosen);
  }else{
    const linked=new Set([row]);
    const pool=plan.resolved.filter(g=>rows.includes(g.chosen));
    for(const id of linked)for(const g of pool){
      const from=origins[g.id];
      if(from&&rows.includes(from)&&(from===id||g.chosen===id)){
        linked.add(from);linked.add(g.chosen);
      }
    }
    for(const g of pool)if(linked.has(g.chosen)||!g.manual){
      delete matches[g.id];delete mappings[g.id];delete origins[g.id];
    }
  }
  return {mappings,origins,matches};
}
export function carryAssignments(previous,members,manual,original){
  const mappings={},origins={};
  for(const [id,old] of priorGroups(previous,members)){
    if(!Object.hasOwn(manual,old))continue;
    mappings[id]=manual[old];
    if(Object.hasOwn(original,old))origins[id]=original[old];
  }
  return {mappings,origins};
}
