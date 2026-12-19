import {key,ownerKey,directionKey,fractionKey,innovativeOwner,onlyUniversal,ownerLimits,orderTiming} from './importers.mjs?v=20261219-schedule7';
const get=(m,k,d=[])=>m.has(k)?m.get(k):d;
const push=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
const older=(a,b)=>b.hours-a.hours||a.number.localeCompare(b.number);
const compatible=(o,w)=>key(o.kind)===key(w.kind)&&o.ownerKeys.has(ownerKey(w.owner));
function available(w,o,outstay,quota){
  return compatible(o,w)&&(!innovativeOwner(w.owner)||(!onlyUniversal(o.note)&&quota>0))&&key(w.state)==='исправный'&&(key(w.cargo)==='порож'||(outstay&&key(w.cargo)==='отстой'))&&!w.direction&&!key(w.path).includes('тим');
}
const fgk='фгкаг';
const quotaStation=v=>directionKey(v).replace(/(?<![\p{L}\p{N}])сугрут(?![\p{L}\p{N}])/gu,'сургут');
const escapeRE=v=>v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** Only explicit, station-specific permission grants innovative capacity.
 * Limits apply to the station across all dispatch rows, not per order. */
export function innovationLimits(dispatch,orders){
  const stations=[...new Set(orders.filter(o=>o.ownerKeys.has(fgk)).map(o=>quotaStation(o.destination)))];
  const limits=new Map();
  const restrict=(dest,n)=>limits.set(dest,Math.min(limits.get(dest)??Infinity,n));
  for(const raw of dispatch.notes||[]){
    const note=quotaStation(raw);
    if(!/иннов|только\s+универсальн/u.test(note))continue;
    const dests=stations.filter(d=>new RegExp('(?<![\\p{L}\\p{N}])'+escapeRE(d)+'(?![\\p{L}\\p{N}])','u').test(note));
    // General «только универсальные» is the default (zero); an explicit
    // station-specific permission is its exception. A station-specific ban
    // always overrides an allowance for that same station.
    if(onlyUniversal(note)){for(const d of dests)restrict(d,0);continue;}
    const numbers=[...note.matchAll(/(?:не\s+более|до|максимум|разрешено|можно)\s*[:=—–-]?\s*(\d+)\s*(?:ваг(?:онов|она|он|\.)?\s*)?иннов[а-я.]*/gu),
      ...note.matchAll(/иннов[а-я.]*\s*(?:вагон[а-я.]*\s*)?(?:не\s+более|до|максимум|[:=])\s*[:=—–-]?\s*(\d+)/gu),
      ...note.matchAll(/(?:^|[\s;:—–-])0\s+иннов[а-я.]*/gu)].map(m=>Number(m[1]??0)).filter(n=>Number.isSafeInteger(n)&&n>=0&&n<=100000);
    // A numeric allowance in a note naming several destinations cannot
    // safely be attributed to each destination. Do not grant capacity.
    if(dests.length===1&&numbers.length)restrict(dests[0],Math.min(...numbers));
    else if(dests.length)for(const d of dests)restrict(d,0);
  }
  return new Map(stations.map(d=>[d,limits.get(d)??0]));
}
function quotaOf(o,quotas){return onlyUniversal(o.note)?0:(quotas.get(quotaStation(o.destination))??0);}
const ownerCap=(o,k)=>o.pickCaps?o.pickCaps.get(k)??0:Infinity;
function capped(o,ws,left,need=Infinity){
  const out=[],used=new Map();
  for(const w of ws){
    if(out.length>=need)break;
    const k=ownerKey(w.owner),n=used.get(k)??0;
    if(n>=ownerCap(o,k))continue;
    if(innovativeOwner(w.owner)){if(!left)continue;left--;}
    used.set(k,n+1);out.push(w);
  }
  return out;
}
/** Per-order owner gates are shared by universal and innovative candidates
 * of the same canonical owner. Station innovation gates feed them too. */
function ownerGates(orders,first){
  const nodes=new Map();
  let next=first;
  for(const o of orders)if(o.pickCaps){
    const g=new Map();
    for(const [k,cap] of o.pickCaps)if(cap>0)g.set(k,{node:next++,cap});
    nodes.set(o.id,g);
  }
  return {nodes,next};
}
function ownerTarget(nodes,o,k,orderNode){
  const gates=nodes.get(o.id);
  return gates?gates.get(k)?.node:orderNode;
}
function linkOwnerGates(g,nodes,o,orderNode){
  for(const {node,cap} of nodes.get(o.id)?.values()??[])edge(g,node,orderNode,cap);
}
/** All innovative FGK wagons of one kind have identical compatibility.
 * A station gate enforces its single shared cap for eligible orders.
 * Refuse a mixed-kind gate rather than allowing flow to change wagon kind. */
function quotaGates(orders,candidates,quotas){
  const gates=new Map();
  for(const o of orders){
    if(!candidates.get(o.id).some(w=>innovativeOwner(w.owner)))continue;
    const d=quotaStation(o.destination),cap=quotaOf(o,quotas);
    if(!cap)continue;
    if(!gates.has(d))gates.set(d,{d,cap,kind:key(o.kind),ids:new Set()});
    const g=gates.get(d);
    if(g.kind!==key(o.kind))throw Error('Для совместного расчёта инновационных вагонов разных видов на одну станцию выберите наряды одного вида.');
    g.ids.add(o.id);
  }
  return gates;
}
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
function graph(n){return Array.from({length:n},()=>[]);}
function edge(g,u,v,cap,cost=0){const e={to:v,rev:g[v].length,cap,cost,original:cap};g[u].push(e);g[v].push({to:u,rev:g[u].length-1,cap:0,cost:-cost,original:0});return e;}
function dinic(g,s,t,limit){
  let flow=0;
  while(flow<limit){
    const l=Array(g.length).fill(-1),q=[s];l[s]=0;
    for(let i=0;i<q.length;i++)for(const e of g[q[i]])if(e.cap>0&&l[e.to]<0){l[e.to]=l[q[i]]+1;q.push(e.to);}
    if(l[t]<0)break;
    const pos=Array(g.length).fill(0);
    function dfs(u,f){if(u===t)return f;for(;pos[u]<g[u].length;pos[u]++){const e=g[u][pos[u]];if(e.cap>0&&l[e.to]===l[u]+1){const n=dfs(e.to,Math.min(f,e.cap));if(n){e.cap-=n;g[e.to][e.rev].cap+=n;return n;}}}return 0;}
    let v;while(flow<limit&&(v=dfs(s,limit-flow)))flow+=v;
  }
  return flow;
}
/** Find maximum feasible number of complete orders in one priority tier.
 * Group wagons by their compatibility signatures; feasibility is integral max-flow.
 * Exhaustive branch-and-bound is bounded. Never claim an unproved optimum. */
function completeSubset(orders, candidates, remaining, quotas){
  const sorted=orders.filter(o=>capped(o,candidates.get(o.id),quotaOf(o,quotas)).length>=remaining.get(o.id)).sort((a,b)=>remaining.get(a.id)-remaining.get(b.id)||candidates.get(a.id).length-candidates.get(b.id).length||a.id.localeCompare(b.id));
  const indices=new Map();
  sorted.forEach((o,j)=>{for(const w of candidates.get(o.id)){if(!indices.has(w.number))indices.set(w.number,{indices:[],innov:innovativeOwner(w.owner),owner:ownerKey(w.owner)});indices.get(w.number).indices.push(j);}});
  const buckets=new Map();
  for(const x of indices.values()){const k=JSON.stringify([x.innov,x.owner,x.indices]);if(!buckets.has(k))buckets.set(k,{...x,count:0});buckets.get(k).count++;}
  const b=[...buckets.values()], n=sorted.length, needs=sorted.map(o=>remaining.get(o.id)), supply=indices.size;
  if(n>80)throw Error('Для совместного расчёта выберите не более 80 нарядов.');
  let evaluations=0;const limit=20000, started=Date.now();
  function feasible(chosen){
    if(++evaluations>limit||Date.now()-started>2500)throw Error('Слишком много конкурирующих нарядов для точной проверки. Выберите меньшую группу.');
    const total=chosen.reduce((a,j)=>a+needs[j],0);
    if(total>supply)return false;
    const gates=quotaGates(chosen.map(j=>sorted[j]),candidates,quotas);
    const ownerNodes=ownerGates(chosen.map(j=>sorted[j]),1+b.length+n);
    let next=ownerNodes.next;
    for(const gate of gates.values()){gate.in=next++;gate.out=next++;}
    const g=graph(next+1),s=0,t=next,set=new Set(chosen);
    for(const j of chosen)linkOwnerGates(g,ownerNodes.nodes,sorted[j],b.length+1+j);
    for(const gate of gates.values()){
      edge(g,gate.in,gate.out,gate.cap);
      for(const j of chosen)if(gate.ids.has(sorted[j].id)){
        const target=ownerTarget(ownerNodes.nodes,sorted[j],fgk,b.length+1+j);
        if(target!==undefined)edge(g,gate.out,target,needs[j]);
      }
    }
    b.forEach((x,i)=>{
      const eligible=x.indices.filter(j=>set.has(j));if(!eligible.length)return;
      edge(g,s,i+1,x.count);
      if(x.innov){
        const ds=new Set(eligible.map(j=>quotaStation(sorted[j].destination)));
        for(const d of ds)if(gates.has(d))edge(g,i+1,gates.get(d).in,x.count);
      }else for(const j of eligible){
        const target=ownerTarget(ownerNodes.nodes,sorted[j],x.owner,b.length+1+j);
        if(target!==undefined)edge(g,i+1,target,x.count);
      }
    });
    for(const j of chosen)edge(g,b.length+1+j,t,needs[j]);
    return dinic(g,s,t,total)===total;
  }
  let best=[];
  for(let j=0;j<n;j++)if(feasible([...best,j]))best.push(j);
  function upper(pos,total){let k=0;for(let j=pos;j<n;j++){if(total+needs[j]>supply)break;total+=needs[j];k++;}return k;}
  function visit(pos,chosen,total){
    if(chosen.length>best.length)best=chosen.slice();
    if(pos===n||chosen.length+upper(pos,total)<=best.length)return;
    const next=[...chosen,pos];
    if(total+needs[pos]<=supply&&feasible(next))visit(pos+1,next,total+needs[pos]);
    visit(pos+1,chosen,total);
  }
  visit(0,[],0);
  return new Set(best.map(j=>sorted[j].id));
}
/** Max cardinality min-cost matching. Costs reward the proven complete subset,
 * then near-completion and longest waiting time. Residual edges resolve overlaps. */
function allocateTier(orders,candidates,remaining,complete,quotas){
  if(orders.length===1){const o=orders[0];return new Map([[o.id,capped(o,candidates.get(o.id),quotaOf(o,quotas),remaining.get(o.id))]]);}
  const wagonMap=new Map();for(const o of orders)for(const w of candidates.get(o.id))wagonMap.set(w.number,w);
  const ws=[...wagonMap.values()].sort(older),n=ws.length,m=orders.length;
  const output=new Map(orders.map(o=>[o.id,[]]));if(!n)return output;
  if(n>5000)throw Error('Слишком большой парк для совместного расчёта. Выберите меньше нарядов.');
  const gates=quotaGates(orders,candidates,quotas);
  const ownerNodes=ownerGates(orders,n+m+1);
  let next=ownerNodes.next;
  for(const gate of gates.values()){gate.in=next++;gate.out=next++;gate.inputs=new Map();gate.outputs=[];}
  const wi=new Map(ws.map((w,i)=>[w.number,i])),g=graph(next+1),s=0,t=next, links=[];
  for(const gate of gates.values())edge(g,gate.in,gate.out,gate.cap);
  const weight=n*n+1,bonus=(10001*weight+n)*n+1;
  let rank=n;
  ws.forEach((w,i)=>{if(i&&w.hours!==ws[i-1].hours)rank=n-i;edge(g,s,1+i,1,-rank);});
  orders.forEach((o,j)=>{
    const need=remaining.get(o.id), node=n+1+j;
    edge(g,node,t,need,-(Math.round(10000/need)*weight+(complete.has(o.id)?bonus:0)));
    linkOwnerGates(g,ownerNodes.nodes,o,node);
    const gate=gates.get(quotaStation(o.destination));
    const fgkTarget=ownerTarget(ownerNodes.nodes,o,fgk,node);
    if(gate?.ids.has(o.id)&&fgkTarget!==undefined)gate.outputs.push({o,e:edge(g,gate.out,fgkTarget,need)});
    for(const w of candidates.get(o.id)){
      const from=wi.get(w.number)+1;
      if(innovativeOwner(w.owner)){
        if(gate?.ids.has(o.id)&&!gate.inputs.has(w.number))gate.inputs.set(w.number,{w,e:edge(g,from,gate.in,1)});
      }else{
        const target=ownerTarget(ownerNodes.nodes,o,ownerKey(w.owner),node);
        if(target!==undefined)links.push({o,w,e:edge(g,from,target,1)});
      }
    }
  });
  const started=Date.now();
  while(true){
    if(Date.now()-started>5000)throw Error('Совместная подборка слишком сложна. Выберите меньше нарядов.');
    const d=Array(g.length).fill(Infinity),prev=Array(g.length),inQ=new Uint8Array(g.length),q=[s];d[s]=0;inQ[s]=1;
    for(let i=0;i<q.length;i++){
      const u=q[i];inQ[u]=0;
      for(const [j,e] of g[u].entries())if(e.cap&&d[e.to]>d[u]+e.cost){d[e.to]=d[u]+e.cost;prev[e.to]=[u,j];if(!inQ[e.to]){inQ[e.to]=1;q.push(e.to);}}
    }
    if(!prev[t])break;
    for(let v=t;v!==s;){const [u,j]=prev[v],e=g[u][j];e.cap--;g[v][e.rev].cap++;v=u;}
  }
  for(const {o,w,e} of links)if(!e.cap)output.get(o.id).push(w);
  for(const gate of gates.values()){
    const picked=[...gate.inputs.values()].filter(({e})=>!e.cap).map(({w})=>w).sort(older);
    let offset=0;
    for(const {o,e} of gate.outputs){
      const count=e.original-e.cap;
      output.get(o.id).push(...picked.slice(offset,offset+count));offset+=count;
    }
    if(offset!==picked.length||offset>gate.cap)throw Error('Не удалось подтвердить лимит инновационных вагонов.');
  }
  for(const id of complete)if(output.get(id).length!==remaining.get(id))throw Error('Не удалось подтвердить полную подборку. Расчёт остановлен.');
  for(const a of output.values())a.sort(older);
  return output;
}
export function optimal(orders,candidates,remaining,quotas=new Map()){
  const used=new Set(),out=new Map(),left=new Map(quotas);
  for(const rank of [...new Set(orders.map(o=>o.priority??4))].sort((a,b)=>a-b)){
    const tier=orders.filter(o=>(o.priority??4)===rank), c=new Map(tier.map(o=>[o.id,candidates.get(o.id).filter(w=>!used.has(w.number)&&(!innovativeOwner(w.owner)||quotaOf(o,left)>0))]));
    const complete=completeSubset(tier,c,remaining,left),alloc=allocateTier(tier,c,remaining,complete,left);
    for(const o of tier){
      const ws=get(alloc,o.id);out.set(o.id,ws);
      const usedByOwner=new Map();
      for(const w of ws){
        const k=ownerKey(w.owner),count=(usedByOwner.get(k)??0)+1;
        if(count>ownerCap(o,k))throw Error('Превышен лимит вагонов собственника.');
        usedByOwner.set(k,count);
        if(used.has(w.number))throw Error('Повторный вагон в подборке.');used.add(w.number);
        if(innovativeOwner(w.owner)){
          const d=quotaStation(o.destination),n=(left.get(d)??0)-1;
          if(n<0||onlyUniversal(o.note))throw Error('Превышен лимит инновационных вагонов.');
          left.set(d,n);
        }
      }
    }
  }
  return out;
}

// Only genuinely identical dispatch rows are interchangeable. Keep the
// original row IDs, even when the choices are presented as one variant.
function orderFamily(o){
  if(!o.request)return o.id;
  return JSON.stringify([...Object.keys(o).filter(k=>k!=='id'&&k!=='ownerKeys').sort().map(k=>[k,o[k]]),['ownerKeys',[...o.ownerKeys].sort()]]);
}
export function reportGroupMembers(report){
  const members={};
  for(const w of report.wagons)if(w.direction&&!['порож','отстой'].includes(key(w.cargo))&&key(w.state)==='исправный'){
    const id=groupId(w);(members[id]??=[]).push(w.number);
  }
  return members;
}
export function sameGroup(previous,current,id){
  const old=previous?.[id],now=current?.[id];
  if(!old?.length||!now?.length)return false;
  const nums=new Set(now);return old.some(n=>nums.has(n));
}
function matchGroups(orders,report,mappings,issues,notices,removed,previous){
  const assigned=new Map(),groups=new Map(),contexts=[],matches={},members=reportGroupMembers(report);
  const families=new Map(orders.map(o=>[o.id,orderFamily(o)]));
  const initialIssues=new Set(orders.filter(o=>get(issues,o.id).length).map(o=>o.id));
  const byId=new Map(orders.map(o=>[o.id,o]));
  for(const w of report.wagons)if(Object.hasOwn(members,groupId(w))&&w.direction&&!['порож','отстой'].includes(key(w.cargo))&&key(w.state)==='исправный')push(groups,groupId(w),w);
  for(const [id,ws] of groups){
    const [dest,frac,kind]=JSON.parse(id);
    const candidates=orders.filter(o=>directionKey(o.destination)===directionKey(dest)&&fractionKey(o.fraction)===frac&&key(o.kind)===kind);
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
  const fits=(o,c)=>{
    if(!eligible(o,c)||eligible(o,c)>capacity(o,c))return false;
    if(o.ownerLimits?.mode!=='additional')return true;
    // Unspecified owners can already belong to the initial equipped volume,
    // but never become candidates for new picks. Bound them across groups.
    const other=ws=>ws.filter(w=>!o.ownerKeys.has(ownerKey(w.owner))).length;
    const previous=removed.has(o.id)?0:other(get(assigned,o.id))-(c.chosen===o.id?other(c.comp.get(o.id)):0);
    return previous+other(c.comp.get(o.id))<=o.ownerLimits.prepared;
  };
  function variants(c){
    const buckets=new Map();
    for(const o of c.plausible){
      const signature=JSON.stringify([families.get(o.id),removed.has(o.id),initialIssues.has(o.id)]);
      push(buckets,signature,o);
    }
    return [...buckets.values()].map(all=>{
      const free=all.filter(o=>fits(o,c));
      if(!free.length)return null;
      const o=free.find(x=>x.id===c.chosen)||free.find(x=>before(x,c)===0)||free.slice().sort((a,b)=>before(b,c)-before(a,c))[0];
      return {id:o.id,ids:free.map(x=>x.id),count:free.length,total:all.length,freeCount:free.filter(x=>before(x,c)===0).length,
        eligible:eligible(o,c),before:before(o,c),quantity:o.quantity,completed:removed.has(o.id),needsReview:initialIssues.has(o.id)};
    }).filter(Boolean).sort((a,b)=>Number(a.completed)-Number(b.completed)||Number(b.before+b.eligible===b.quantity)-Number(a.before+a.eligible===a.quantity)||b.eligible-a.eligible);
  }
  function assign(c,o,manual=false){
    if(!o||!c.plausible.includes(o)||!fits(o,c))return false;
    c.chosen=o.id;c.manual=manual;matches[c.id]=o.id;
    if(!removed.has(o.id)){
      const allowed=c.comp.get(o.id);
      assigned.set(o.id,get(assigned,o.id).concat(allowed));
      if(allowed.length!==c.ws.length)push(notices,o.id,'Часть сопоставленной группы не соответствует собственникам; не зачтена.');
    }
    return true;
  }
  for(const c of contexts){
    if(!Object.hasOwn(mappings,c.id))continue;
    const chosen=mappings[c.id];
    if(chosen==='__ignore__'){c.chosen=chosen;c.manual=true;matches[c.id]=chosen;continue;}
    if(!assign(c,byId.get(chosen),true))c.reason='Прежнее сопоставление не подходит по собственникам или оставшемуся объёму. Выберите заново.';
  }
  // Preserve a previously established automatic assignment if some of the
  // same wagons remain in the group. Reused numbering alone is not evidence.
  for(const c of contexts){
    if(c.chosen||c.reason||!sameGroup(previous?.members,members,c.id))continue;
    const o=byId.get(previous?.matches?.[c.id]);
    if(o&&c.plausible.includes(o)&&eligible(o,c)===c.ws.length&&(!get(issues,o.id).length||removed.has(o.id)))assign(c,o);
  }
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
      if(v.total>1?competitors.length>v.freeCount:competitors.reduce((n,x)=>n+x.ws.length,0)>capacity(o,c))continue;
      if(assign(c,o))progress=true;
    }
  }
  // Pending groups block rows to which they can still belong. An unmatched
  // group with no valid variant may be a data inconsistency, not evidence that
  // those orders are empty. Fully filled rows stay excluded.
  for(const c of contexts)if(!c.chosen){
    const noVariant=variants(c).length===0;
    for(const o of c.plausible)if(!removed.has(o.id)&&(fits(o,c)||((o.complex||noVariant)&&capacity(o,c)>0)))push(issues,o.id,'Требуется сопоставление группы с нарядом.');
  }
  const reviews=[],resolved=[];
  for(const c of contexts){
    const options=variants(c);
    const record={id:c.id,direction:c.ws[0].direction,fraction:c.ws[0].cargo,count:c.ws.length,
      owners:[...new Set(c.ws.map(w=>w.owner))].sort(),options,chosen:c.chosen,manual:c.manual,reason:c.reason,
      choice:c.chosen&&c.chosen!=='__ignore__'?byId.get(c.chosen)?.id:''};
    (c.chosen?resolved:reviews).push(record);
  }
  return {assigned,reviews,resolved,matches,members};
}

// Check the complete report, including already assigned and unavailable wagons.
// An absent label is a warning only: it is not evidence that the owner is invalid.
function unmatchedLabels(labels,reportOwners){
  const missing=new Map();
  for(const name of labels){
    const k=ownerKey(name);
    if(k&&!reportOwners.has(k)&&!missing.has(k))missing.set(k,name);
  }
  return [...missing.values()];
}

// The PDF often omits the year. Use the closest calendar occurrence to
// the dispatch, never the workstation clock (the PDF can be a saved snapshot).
function calendarDay(day,month,year){
  if(!(year>=1000&&year<=9999&&month>=1&&month<=12&&day>=1&&day<=31))return null;
  const t=Date.UTC(year,month-1,day);
  return new Date(t).getUTCMonth()===month-1?t:null;
}
function nearYear(day,month,anchor){
  const year=new Date(anchor).getUTCFullYear();
  return [year,year-1,year+1].sort((a,b)=>Math.abs(Date.UTC(a,month-1,day)-anchor)-Math.abs(Date.UTC(b,month-1,day)-anchor))[0];
}
function reportDay(dispatch,report){
  const stamp=key(report.stamp);
  const months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
  const long=stamp.match(/(?:^|\s)(\d{1,2})\s+([а-я]+)(?:\s+(\d{4})(?!\d))?/u);
  const numeric=stamp.match(/(?:^|\s)(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?!\d)/u);
  if(!numeric&&!long)return null;
  const [,d,m,y]=numeric||long;
  const month=numeric?Number(m):months.indexOf(m)+1;
  if(y)return calendarDay(+d,month,+y);
  const ref=dispatch.dates?.join(' ').match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/u);
  const anchor=ref?calendarDay(+ref[1],+ref[2],+ref[3]):null;
  return anchor==null?null:calendarDay(+d,month,nearYear(+d,month,anchor));
}
function dateStatus(timing,day){
  if(!timing.strictLabel)return '';
  if(day==null||!timing.window)return 'unknown';
  const [d1,m1,y1,d2,m2,y2]=timing.window;
  const crossesYear=m1>m2?1:0;
  const endYear=y2??(y1?y1+crossesYear:nearYear(d2,m2,day));
  const start=calendarDay(d1??d2,m1??m2,y1??endYear-crossesYear);
  const end=calendarDay(d2,m2,endYear);
  if(start==null||end==null||start>end)return 'unknown';
  return day<start?'early':day>end?'late':day===end?'last':'active';
}

// A strict date can raise priority within a queue, never jump an earlier one.
function pickPriority(o){
  const queue=o.timing.queue||(o.priority>0&&o.priority<4?o.priority:0);
  const urgent=o.dateStatus==='last'||o.dateStatus==='active';
  if(!queue)return urgent?0:200;
  return queue*2-(urgent?1:0);
}

export function makePlan(dispatch,report,selected=[],mappings={},reviewed={},holds=[],completed=[],previous={}){
  const day=reportDay(dispatch,report);
  const orders=[],issues=new Map(),notices=new Map(),fold=new Set(holds),selectedSet=new Set(selected),removed=new Set(completed);
  for(const raw of dispatch.orders){
    const o={...raw,reviewedOwners:Object.hasOwn(reviewed,raw.id),ownerKeys:new Set((reviewed[raw.id]||raw.owners).map(ownerKey).filter(Boolean)),ownerLimits:ownerLimits(raw.owners_raw,raw.quantity)};
    o.timing=raw.timing??orderTiming(raw);
    o.dateStatus=dateStatus(o.timing,day);
    o.priority=pickPriority(o);
    if(o.ownerLimits?.mode==='unresolved'){
      push(issues,o.id,'Не удалось однозначно прочитать количества по собственникам. Проверьте исходную разнарядку.');o.pickCaps=new Map();
    }else if(o.ownerLimits){
      const keys=new Set(o.ownerLimits.entries.map(e=>e.key));
      if(keys.size!==o.ownerKeys.size||[...keys].some(k=>!o.ownerKeys.has(k))){
        push(issues,o.id,'Сверенные собственники не совпадают с количествами в разнарядке.');o.invalidOwnerReview=true;
      }
    }
    if(!o.ownerKeys.size)push(issues,o.id,'Не заданы допустимые собственники.');
    if(o.complex&&!Object.hasOwn(reviewed,o.id))push(issues,o.id,'Сверьте составное поле собственников и индивидуальные ограничения.');
    if(fold.has(o.id))push(issues,o.id,'Ранее собранная группа исчезла из отчёта. Проверьте, актуален ли наряд.');
    orders.push(o);
  }
  const {assigned,reviews,resolved,matches,members}=matchGroups(orders,report,mappings,issues,notices,removed,previous);
  const active=orders.filter(o=>!removed.has(o.id));
  const reportOwners=new Set(report.wagons.map(w=>ownerKey(w.owner)).filter(Boolean));
  const limits=innovationLimits(dispatch,orders),occupied=new Map();
  // Count each already directed innovative wagon on the station, including
  // unresolved and archived groups: matching cannot create extra permission.
  for(const w of report.wagons)if(innovativeOwner(w.owner)&&w.direction&&!['порож','отстой'].includes(key(w.cargo))){
    const d=quotaStation(w.direction);occupied.set(d,(occupied.get(d)??0)+1);
  }
  const quotas=new Map([...limits].map(([d,n])=>[d,Math.max(0,n-(occupied.get(d)??0))]));
  const remaining=new Map(active.map(o=>[o.id,Math.max(0,o.quantity-get(assigned,o.id).length)]));
  // Additional caps do not depend on the unknown original owner mix.
  // Whole-order caps, in contrast, are reduced by already matched wagons.
  for(const o of active)if(o.ownerLimits?.entries){
    const counts=new Map();
    for(const w of get(assigned,o.id))counts.set(ownerKey(w.owner),(counts.get(ownerKey(w.owner))??0)+1);
    o.pickCaps=new Map(o.ownerLimits.entries.map(e=>{
      const n=o.ownerLimits.mode==='total'?counts.get(e.key)??0:0;
      if(n>e.count)push(issues,o.id,'Состав собранной группы превышает лимит собственника '+e.label+'. Требуется сверка.');
      return [e.key,o.invalidOwnerReview?0:Math.max(0,e.count-n)];
    }));
    if(o.ownerLimits.mode==='additional'&&get(assigned,o.id).length<o.ownerLimits.prepared)
      push(notices,o.id,'В отчёте собрано меньше первоначально оборудованного объёма. Подбор ограничен указанными количествами.');
  }
  for(const o of active){
    if(!remaining.get(o.id))continue;
    const label=o.timing.strictLabel;
    if(o.dateStatus==='early')push(notices,o.id,label+'. По дате PDF срок ещё не наступил. Подбор доступен заранее.');
    if(o.dateStatus==='late')push(notices,o.id,label+'. По дате PDF срок прошёл. Подбор остаётся доступным.');
    if(o.dateStatus==='unknown')push(notices,o.id,'Не удалось проверить строгую дату. Сверьте примечание и дату PDF. Подбор остаётся доступным.');
  }
  const candidates=new Map(active.map(o=>[o.id,remaining.get(o.id)?report.wagons.filter(w=>ownerCap(o,ownerKey(w.owner))>0&&available(w,o,dispatch.outstay_allowed,quotaOf(o,quotas))).sort(older):[]]));
  const selectedOrders=active.filter(o=>selectedSet.has(o.id)&&!get(issues,o.id).length&&remaining.get(o.id));
  const allocation=optimal(selectedOrders,candidates,remaining,quotas);
  // The optimizer always sees the full snapshot. Rebuild the remaining pool
  // from its final allocation so deselection and PDF refresh release picks.
  const pickedBy=new Map(),stationPicks=new Map(),ownPicks=new Map();
  for(const o of selectedOrders){
    const d=quotaStation(o.destination);
    let count=0;
    for(const w of get(allocation,o.id)){
      pickedBy.set(w.number,o.id);
      if(innovativeOwner(w.owner))count++;
    }
    ownPicks.set(o.id,count);
    stationPicks.set(d,(stationPicks.get(d)??0)+count);
  }
  const rows=active.map(o=>{
    const id=o.id,actual=get(assigned,id).length,problem=get(issues,id),selected=selectedSet.has(id);
    const d=quotaStation(o.destination);
    // Keep this row's own picks, excluding both numbers and station allowance
    // consumed by other rows, even for an unselected order's preview.
    const otherInnov=(stationPicks.get(d)??0)-(ownPicks.get(id)??0);
    const allowance=Math.max(0,quotaOf(o,quotas)-otherInnov);
    const c=candidates.get(id).filter(w=>(!pickedBy.has(w.number)||pickedBy.get(w.number)===id)
      &&(allowance>0||!innovativeOwner(w.owner)));
    const pool=capped(o,c,allowance);
    const proposed=selected?get(allocation,id):!problem.length?pool.slice(0,remaining.get(id)):[];
    const possible=actual+proposed.length;
    const innovation=o.ownerKeys.has(fgk)?{limit:limits.get(d)??0,occupied:occupied.get(d)??0,remaining:allowance,onlyUniversal:onlyUniversal(o.note)}:null;
    if(innovation&&(innovation.occupied>innovation.limit||innovation.onlyUniversal&&get(assigned,id).some(w=>innovativeOwner(w.owner))))push(notices,id,'В отчёте уже есть инновационные вагоны сверх разрешения. Проверьте оборудованные группы.');
    const ownerCaps=o.ownerLimits?.entries?.map(e=>({label:e.label,limit:ownerCap(o,e.key),picked:proposed.filter(w=>ownerKey(w.owner)===e.key).length}))??null;
    const unmatchedOwners=unmatchedLabels(reviewed[id]??o.owners,reportOwners);
    return {id,dateStatus:o.dateStatus,unmatchedOwners,assigned:actual,available:pool.length,proposed:proposed.length,innovation,ownerCaps,current_pct:Math.round(1000*actual/o.quantity)/10,
      possible_pct:problem.length?null:Math.round(1000*possible/o.quantity)/10,deficit:problem.length?null:Math.max(0,o.quantity-possible),
      state:problem.length?'review':!remaining.get(id)?'complete':possible===o.quantity?'possible':proposed.length?'partial':'short',
      issues:[...new Set(problem)],notices:[...new Set(get(notices,id))],wagons:selected?proposed:[],matching:selected?c:[]};
  });
  return {rows,reviews,resolved,matches,members,report_count:report.wagons.length,empty_count:report.wagons.filter(w=>key(w.cargo)==='порож'&&key(w.state)==='исправный'&&key(w.kind)==='пв').length,
    outstay_count:report.wagons.filter(w=>key(w.cargo)==='отстой'&&key(w.state)==='исправный'&&key(w.kind)==='пв').length};
}
