import {pairGroups} from './allocation.mjs?v=24';
import {category} from './limits.mjs?v=24';
import {key,ownerKey,quotaKey,awaitingTransfer,directionKey,fractionKey,compatible} from './rules.mjs?v=24';
const get=(m,k,d=[])=>m.has(k)?m.get(k):d;
const push=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
export const groupId=w=>JSON.stringify([key(w.direction),fractionKey(w.cargo),key(w.kind)]);
const numberedDirection=/(?:\s*\(\s*(\d+)\s*\))\s*$/u;
export function formatGroupDirection(name){
  return String(name??'').trim().replace(numberedDirection,' $1');
}
// The report's physical group labels are presentation only. The original
// destination and row ID remain unchanged for subsequent matching.
export function matchedDestination(order,resolved=[]){
  const names=[...new Set(resolved.filter(g=>g.chosen===order.id&&g.direction).map(g=>g.direction))]
    .sort((a,b)=>a.localeCompare(b,'ru',{numeric:true}));
  if(!names.length)return order.destination;
  if(names.length===1)return formatGroupDirection(names[0]);
  const indices=names.map(n=>n.match(numberedDirection)?.[1]);
  if(indices.every(Boolean)&&names.every(n=>directionKey(n)===directionKey(names[0])))
    return names[0].replace(numberedDirection,'').trim()+' '+indices.join(', ');
  return names.map(formatGroupDirection).join(' / ');
}
// Only genuinely identical dispatch rows are interchangeable. Keep the
// original row IDs, even when the choices are presented as one variant.
function orderFamily(o){
  if(!o.request)return o.id;
  return JSON.stringify([...Object.keys(o).filter(k=>k!=='id'&&k!=='ownerKeys').sort().map(k=>[k,o[k]]),['ownerKeys',[...o.ownerKeys].sort()]]);
}
function isAssigned(w){
  return w.direction&&!['порож','отстой'].includes(key(w.cargo))&&key(w.state)==='исправный'&&!awaitingTransfer(w.owner);
}
export function reportGroupMembers(report){
  const members={};
  for(const w of report.wagons)if(isAssigned(w)){
    const id=groupId(w);(members[id]??=[]).push(w.number);
  }
  return members;
}
export function sameGroup(previous,current,id){
  const old=previous?.[id],now=current?.[id];
  if(!old?.length||!now?.length)return false;
  // Growth is normal. Require a strict majority of the old numbers to remain.
  const nums=new Set(now);
  return old.filter(n=>nums.has(n)).length*2>old.length;
}
// The index in brackets is entered by hand and can change on update.
// Do not carry a decision across a change of destination, fraction or kind.
export function priorGroups(previous={},current={}){
  const source=new Map(),origins=new Map();
  for(const [id,numbers] of Object.entries(previous))for(const n of numbers)source.set(n,id);
  const route=id=>{
    const [dest,fraction,kind]=JSON.parse(id);
    return JSON.stringify([directionKey(dest),fraction,kind]);
  };
  for(const [id,numbers] of Object.entries(current)){
    const overlap=new Map();
    for(const n of numbers){
      const old=source.get(n);
      if(old)overlap.set(old,(overlap.get(old)||0)+1);
    }
    const matches=[...overlap].filter(([old,n])=>n*2>previous[old].length&&route(old)===route(id));
    if(matches.length===1)origins.set(id,matches[0][0]);
  }
  return origins;
}

// Compare only groups competing for the same rows. An unresolved conflict
// in another component cannot stop deterministic matches elsewhere.
function distribute(groups,assign,orders){
  const byOrder=new Map();
  for(const c of groups)for(const o of c.targets)push(byOrder,o,c);
  const seen=new Set();
  for(const first of groups){
    if(seen.has(first))continue;
    const batch=new Set([first]),rows=new Set();
    for(const c of batch){
      seen.add(c);
      for(const o of c.targets)if(!rows.has(o)){
        rows.add(o);
        for(const other of byOrder.get(o))batch.add(other);
      }
    }
    if(batch.size>rows.size)continue;
    const priority=orders.filter(o=>rows.has(o)).sort((a,b)=>(a.timing.queue||Infinity)-(b.timing.queue||Infinity)||
      a.groupStart-b.groupStart||a.strictDistance-b.strictDistance);
    for(const {c,o} of pairGroups([...batch],priority))assign(c,o);
  }
}
function allowedComposition(o,ws,manual=false){
  const limits={...o.typeLimits},counts=new Map();
  for(const w of ws){
    const type=category(w.owner);
    if(type&&--limits[type]<0)return false;
    const k=quotaKey(o,ownerKey(w.owner));
    counts.set(k,(counts.get(k)||0)+1);
  }
  if(ws.length>o.quantity&&o.ownerLimits?.entries)
    return o.ownerLimits.entries.every(e=>(counts.get(e.key)||0)>=e.count);
  if(o.ownerLimits?.mode==='total')
    return o.ownerLimits.entries.every(e=>(counts.get(e.key)||0)<=e.count);
  if(o.ownerLimits?.mode==='additional'){
    const allowed=o.ownerLimits.entries.reduce((n,e)=>n+Math.min(e.count,counts.get(e.key)||0),0);
    // An operator can identify the initial prepared batch even if none
    // of its owners appear in the instructions for the remaining wagons.
    return (manual||allowed>0)&&ws.length-allowed<=o.ownerLimits.prepared;
  }
  return true;
}
export function matchGroups(orders,report,mappings,issues,notices,removed,previous){
  const assigned=new Map(),groups=new Map(),contexts=[],matches={},members=reportGroupMembers(report);
  const families=new Map(orders.map(o=>[o.id,orderFamily(o)]));
  const origins=priorGroups(previous?.members,members);
  // The same name can be issued again after departure. Keep the known
  // numbers of archived groups across empty reports, not a reservation on a name.
  const retired={};
  for(const id of removed){
    const numbers=new Set(previous?.retired?.[id]||[]);
    for(const [group,order] of Object.entries(previous?.matches||{})){
      if(order===id)for(const n of previous.members?.[group]||[])numbers.add(n);
    }
    if(numbers.size)retired[id]=[...numbers];
  }
  const initialIssues=new Set(orders.filter(o=>get(issues,o.id).length).map(o=>o.id));
  const byId=new Map(orders.map(o=>[o.id,o]));
  for(const w of report.wagons)if(isAssigned(w))push(groups,groupId(w),w);
  for(const [id,ws] of groups){
    // A completed order can disappear from the sheet before its wagons leave the report.
    if(origins.has(id)&&previous?.matches?.[origins.get(id)]==='__retired__'){
      matches[id]='__retired__';
      continue;
    }
    const [dest,frac,kind]=JSON.parse(id);
    const candidates=orders.filter(o=>!o.awaitingApproval&&directionKey(o.destination)===directionKey(dest)&&
      fractionKey(o.fraction)===frac&&key(o.kind)===kind&&
      (!retired[o.id]||ws.some(w=>retired[o.id].includes(w.number))));
    if(!candidates.length)continue;
    const comp=new Map(candidates.map(o=>[o.id,o.ownerLimits?.mode==='additional'?ws:ws.filter(w=>compatible(o,w))]));
    let plausible=candidates.filter(o=>comp.get(o.id).length||o.complex);
    if(!plausible.length)plausible=candidates;
    if(plausible.every(o=>removed.has(o.id)))continue;
    contexts.push({id,ws,plausible,comp,chosen:'',manual:false,reason:''});
  }
  // Stable order within equivalent choices; explicit selections always reserve
  // capacity before automatic matching, regardless of report row order.
  contexts.sort((a,b)=>a.id.localeCompare(b.id,'ru',{numeric:true}));
  const before=(o,c)=>removed.has(o.id)?0:get(assigned,o.id).length-(c.chosen===o.id?c.comp.get(o.id).length:0);
  const capacity=(o,c)=>o.quantity-before(o,c);
  const eligible=(o,c)=>c.comp.get(o.id).length;
  const fits=(o,c,manual=false)=>{
    const n=eligible(o,c);
    if(!n)return false;
    if(n>capacity(o,c)){
      // Only a whole, compatible PDF group may exceed plan. Never append
      // it to another group or displace a row that can take it in full.
      if(before(o,c)!==0||n!==c.ws.length)return false;
      if(c.plausible.some(x=>x.quantity>=n&&eligible(x,c)===n))return false;
    }
    // Every path (new, retained, manual, fallback) must check the complete
    // composition. Do not count this group's own wagons twice when editing.
    const all=get(assigned,o.id);
    const combined=c.chosen===o.id&&!removed.has(o.id)?all:all.concat(c.comp.get(o.id));
    return allowedComposition(o,combined,manual);
  };
  function variants(c){
    const buckets=new Map();
    for(const o of c.plausible){
      const signature=JSON.stringify([families.get(o.id),removed.has(o.id),initialIssues.has(o.id)]);
      push(buckets,signature,o);
    }
    return [...buckets.values()].map(all=>{
      const free=all.filter(o=>fits(o,c,true));
      if(!free.length)return null;
      const o=free.find(x=>x.id===c.chosen)||free.find(x=>before(x,c)===0)||free.slice().sort((a,b)=>before(b,c)-before(a,c))[0];
      return {id:o.id,ids:free.map(x=>x.id),count:free.length,total:all.length,freeCount:free.filter(x=>before(x,c)===0).length,
        eligible:eligible(o,c),before:before(o,c),quantity:o.quantity,completed:removed.has(o.id),needsReview:initialIssues.has(o.id)};
    }).filter(Boolean).sort((a,b)=>Number(a.completed)-Number(b.completed)||Number(b.before+b.eligible===b.quantity)-Number(a.before+a.eligible===a.quantity)||b.eligible-a.eligible);
  }
  function assign(c,o,manual=false){
    if(!o||!c.plausible.includes(o)||!fits(o,c,manual))return false;
    c.chosen=o.id;c.manual=manual;matches[c.id]=o.id;
    if(!removed.has(o.id)){
      const allowed=c.comp.get(o.id);
      assigned.set(o.id,get(assigned,o.id).concat(allowed));
      if(allowed.length!==c.ws.length)push(notices,o.id,'Часть сопоставленной группы не соответствует собственникам; не зачтена.');
    }
    return true;
  }
  for(const c of contexts){
    const old=previous?.members?.[c.id];
    const prior=previous?.matches?.[c.id];
    const reused=(removed.has(prior)||prior==='__retired__')&&!c.ws.some(w=>old?.includes(w.number));
    const changed=old?.length&&!origins.has(c.id)&&!reused;
    // Persist the review until the operator explicitly decides on the new group.
    if(changed||previous?.pendingGroups?.includes(c.id)&&!Object.hasOwn(mappings,c.id)){
      c.reason='Состав группы существенно изменился. Подтвердите её принадлежность заново.';
      c.changed=true;
      continue;
    }
    if(!Object.hasOwn(mappings,c.id))continue;
    const chosen=mappings[c.id];
    if(chosen==='__ignore__'){c.chosen=chosen;c.manual=true;matches[c.id]=chosen;continue;}
    if(!assign(c,byId.get(chosen),true))c.reason='Прежнее сопоставление не подходит по собственникам или оставшемуся объёму. Выберите заново.';
  }
  // Snapshot manual reservations only. Operators may correct an inferred
  // match even if another automatic group currently fills the target row.
  for(const c of contexts)c.editable=variants(c);
  // Preserve a previously established automatic assignment if most of the
  // same wagons remain in the group. Reused numbering alone is not evidence.
  for(const c of contexts){
    if(c.chosen||c.reason||!origins.has(c.id))continue;
    const o=byId.get(previous?.matches?.[origins.get(c.id)]);
    if(o&&c.plausible.includes(o)&&eligible(o,c)===c.ws.length&&(!get(issues,o.id).length||removed.has(o.id)))assign(c,o);
  }
  const pending=[];
  for(const c of contexts){
    if(c.chosen||c.reason)continue;
    if(c.plausible.some(o=>removed.has(o.id)&&fits(o,c)||o.complex&&initialIssues.has(o.id)))continue;
    c.targets=new Set(c.plausible.filter(o=>!removed.has(o.id)&&!initialIssues.has(o.id)&&
      !before(o,c)&&eligible(o,c)===c.ws.length&&c.ws.length<=o.quantity&&
      fits(o,c)));
    if(c.targets.size)pending.push(c);
  }
  distribute(pending,assign,orders);
  // Keep the existing rules for several groups sharing one row, a single
  // over-plan group, and cases with conflicting or incomplete evidence.
  let progress=true;
  while(progress){
    progress=false;
    for(const c of contexts){
      if(c.chosen||c.reason)continue;
      const options=variants(c);
      if(options.length!==1)continue;
      const v=options[0],o=byId.get(v.id);
      // Different request numbers, completed orders, uncertain owner lists,
      // and partial owner matches must never be treated as interchangeable.
      if(v.completed||v.needsReview||v.eligible!==c.ws.length)continue;
      if(o.ownerLimits?.mode==='additional'&&!c.ws.some(w=>compatible(o,w)))continue;
      if(c.plausible.some(x=>x.complex&&get(issues,x.id).length&&capacity(x,c)>0))continue;
      // Separate indexed groups go into unused identical rows if available.
      // If every identical row has a partial group, let the user decide
      // whether a new indexed group belongs to one of them.
      if(v.total>1&&!v.freeCount)continue;
      const competitors=contexts.filter(other=>{
        if(other.chosen||other.reason)return false;
        const vs=variants(other);
        return vs.length===1&&!vs[0].completed&&!vs[0].needsReview&&families.get(vs[0].id)===families.get(v.id)&&vs[0].eligible===other.ws.length;
      });
      if(v.eligible>o.quantity){
        if(c.plausible.length!==1||competitors.length!==1)continue;
      }else if(v.total>1?competitors.length>v.freeCount:competitors.reduce((n,x)=>n+x.ws.length,0)>capacity(o,c))continue;
      if(assign(c,o))progress=true;
    }
  }
  // Pending groups block rows to which they can still belong. An unmatched
  // group with no valid variant may be a data inconsistency, not evidence that
  // those orders are empty. Fully filled rows stay excluded.
  for(const c of contexts)if(!c.chosen){
    const noVariant=variants(c).length===0;
    for(const o of c.plausible)if(!removed.has(o.id)&&(fits(o,c,true)||((o.complex||noVariant)&&capacity(o,c)>0)))push(issues,o.id,'Требуется сопоставление группы с нарядом.');
  }
  const reviews=[],resolved=[];
  for(const c of contexts){
    const options=variants(c);
    // Keep an explicit route back to a row occupied by an automatic match.
    if(c.chosen)for(const option of c.editable){
      if(option.completed||option.needsReview||option.eligible!==c.ws.length||
         options.some(x=>x.ids.some(id=>option.ids.includes(id))))continue;
      options.push({...option,redistribute:true});
    }
    const estimated=!!c.chosen&&!c.manual&&c.plausible.filter(o=>!removed.has(o.id)&&
      eligible(o,c)===c.ws.length&&c.ws.length<=o.quantity&&allowedComposition(o,c.ws)).length>1;
    // Check an empty target, independently of automatic or manual reservations.
    // Exchanges never split a group or create an over-plan assignment.
    const wholeTargets=c.chosen&&c.chosen!=='__ignore__'?c.plausible.filter(o=>
      !removed.has(o.id)&&!initialIssues.has(o.id)&&c.ws.length<=o.quantity&&
      eligible(o,c)===c.ws.length&&allowedComposition(o,c.ws,true)).map(o=>o.id):[];
    const record={wholeTargets,id:c.id,direction:c.ws[0].direction,fraction:c.ws[0].cargo,count:c.ws.length,
      owners:[...new Set(c.ws.map(w=>w.owner))].sort(),options,chosen:c.chosen,manual:c.manual,estimated,reason:c.reason,
      choice:c.chosen&&c.chosen!=='__ignore__'?byId.get(c.chosen)?.id:''};
    (c.chosen?resolved:reviews).push(record);
  }
  return {assigned,reviews,resolved,matches,members,retired,pendingGroups:contexts.filter(c=>c.changed).map(c=>c.id)};
}

