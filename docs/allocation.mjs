import {key,ownerKey,quotaKey,ownerCap} from './rules.mjs?v=24';
import {category,allowance,capped} from './limits.mjs?v=24';
export const older=(a,b)=>b.hours-a.hours||a.number.localeCompare(b.number);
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
// Wagons of the same kind, canonical owner and FGK class share eligibility.
// The flow network counts them once. Its solution is expanded to real numbers
// in descending dwell order, with the earliest priority getting first choice.
function stock(orders,candidates){
  const pools=new Map(),seen=new Set();
  for(const o of orders)for(const w of candidates.get(o.id)){
    if(seen.has(w.number))continue;
    seen.add(w.number);
    const kind=key(w.kind),owner=ownerKey(w.owner),type=category(w.owner);
    const id=JSON.stringify([kind,owner,type]);
    if(!pools.has(id))pools.set(id,{kind,owner,type,ws:[]});
    pools.get(id).ws.push(w);
  }
  for(const pool of pools.values())pool.ws.sort(older);
  return [...pools.values()];
}
function network(orders,pools,demand,prices){
  const g=graph(2),s=0,t=1,node=()=>g.push([])-1;
  const stationNodes=new Map(),targets=new Map(),links=[];
  for(const o of orders){
    const target=node(),byOwner=new Map();
    targets.set(o.id,target);
    for(const pool of pools){
      const {kind,owner,type}=pool;
      if(kind!==o.kindKey||!o.ownerKeys.has(owner)||!ownerCap(o,owner))continue;
      const limit=type?allowance(o,type):Infinity;
      if(!limit)continue;
      const quota=quotaKey(o,owner);
      if(!byOwner.has(quota)){
        const n=node();
        edge(g,n,target,Math.min(ownerCap(o,owner),demand.get(o.id)));
        byOwner.set(quota,n);
      }
      if(!pool.node)pool.node=node();
      let from=pool.node;
      if(type&&Number.isFinite(o.station[type].remaining)){
        const k=JSON.stringify([o.destKey,type]);
        if(!stationNodes.has(k)){
          const n=node();
          edge(g,from,n,o.station[type].remaining);
          stationNodes.set(k,{n,kind});
        }
        const gate=stationNodes.get(k);
        if(gate.kind!==kind)throw Error('Для одного лимита ФГК по станции выберите наряды одного рода вагонов.');
        from=gate.n;
      }
      const e=edge(g,from,byOwner.get(quota),Math.min(limit,demand.get(o.id)));
      links.push({pool,o,e});
    }
  }
  for(const p of pools){
    if(!p.node)continue;
    if(prices)for(const w of p.ws)edge(g,s,p.node,1,-prices.get(w.hours));
    else edge(g,s,p.node,p.ws.length);
    delete p.node;
  }
  return {g,s,t,links,targets};
}

function completeSubset(orders,locked,pools,need,candidates){
  const options=orders.filter(o=>capped(o,candidates.get(o.id),{
    innov:allowance(o,'innov'),universal:allowance(o,'universal')
  }).length>=need.get(o.id)).sort((a,b)=>need.get(a.id)-need.get(b.id)||
    candidates.get(a.id).length-candidates.get(b.id).length||a.id.localeCompare(b.id));
  const n=options.length;
  if(n>80)throw Error('Для совместного расчёта выберите не более 80 конкурирующих нарядов.');
  const fixed=locked.reduce((sum,o)=>sum+need.get(o.id),0);
  const supply=pools.reduce((sum,p)=>sum+p.ws.length,0)-fixed;
  let evaluations=0;
  const started=Date.now();
  function feasible(chosen,total){
    if(++evaluations>20000||Date.now()-started>2500)throw Error('Слишком много конкурирующих нарядов. Выберите меньшую группу.');
    const check=locked.concat(chosen);
    const {g,s,t,targets}=network(check,pools,need);
    for(const o of check)edge(g,targets.get(o.id),t,need.get(o.id));
    return dinic(g,s,t,fixed+total)===fixed+total;
  }
  // Equal demands with the same constraints are interchangeable for
  // feasibility. Keep the first subset in the original deterministic order.
  const signature=options.map(o=>JSON.stringify([need.get(o.id),o.kindKey,
    [...o.ownerKeys].sort().map(k=>[k,quotaKey(o,k),ownerCap(o,k)]),
    o.station?[o.destKey,allowance(o,'universal'),allowance(o,'innov')]:null]));
  const excluded=new Set();
  let best=[];
  function visit(pos,chosen,total){
    while(pos<n&&excluded.has(signature[pos]))pos++;
    if(chosen.length>best.length)best=chosen;
    let bound=chosen.length,used=total;
    for(let i=pos;i<n;i++){
      if(excluded.has(signature[i]))continue;
      used+=need.get(options[i].id);
      if(used>supply)break;
      bound++;
    }
    if(bound<=best.length)return;
    const o=options[pos],next=chosen.concat(o),sum=total+need.get(o.id);
    if(sum<=supply&&feasible(next,sum))visit(pos+1,next,sum);
    excluded.add(signature[pos]);
    visit(pos+1,chosen,total);
    excluded.delete(signature[pos]);
  }
  visit(0,[],0);
  return new Set(locked.concat(best).map(o=>o.id));
}

// Add mandatory demand first, then optional picks. Never undo a unit already
// delivered to the sink. Reverse edges elsewhere may change its wagon or owner.
function augment(g,s,t,started){
  while(true){
    const d=Array(g.length).fill(Infinity),prev=Array(g.length),inQ=new Uint8Array(g.length),q=[s];
    d[s]=0;inQ[s]=1;
    for(let i=0;i<q.length;i++){
      if(i%128===0&&Date.now()-started>5000)throw Error('Совместная подборка слишком сложна. Выберите меньше нарядов.');
      const u=q[i];inQ[u]=0;
      for(const [j,e] of g[u].entries())if(e.cap&&d[e.to]>d[u]+e.cost){
        d[e.to]=d[u]+e.cost;prev[e.to]=[u,j];
        if(e.to!==t&&!inQ[e.to]){inQ[e.to]=1;q.push(e.to);}
      }
    }
    if(!prev[t])return;
    for(let v=t;v!==s;){
      const [u,j]=prev[v],e=g[u][j];e.cap--;g[v][e.rev].cap++;v=u;
    }
  }
}
// Match whole PDF groups to distinct rows. Residual edges let a flexible
// group move to another row when a more restricted group needs its place.
// One exact fit outweighs all priority differences in the component.
export function pairGroups(groups,orders){
  const g=graph(2+groups.length+orders.length),links=[];
  const weight=groups.length*orders.length+1;
  groups.forEach((c,i)=>{
    const from=2+i;
    edge(g,0,from,1);
    orders.forEach((o,j)=>{
      if(!c.targets.has(o))return;
      const cost=(o.quantity===c.ws.length?0:weight)+j;
      links.push({c,o,e:edge(g,from,2+groups.length+j,1,cost)});
    });
  });
  orders.forEach((o,j)=>edge(g,2+groups.length+j,1,1));
  augment(g,0,1,Date.now());
  const pairs=links.filter(x=>!x.e.cap);
  // An incomplete assignment could silently consume a competing group's row.
  return pairs.length===groups.length?pairs:[];
}
function allocate(orders,pools,need,required){
  const ws=pools.flatMap(p=>p.ws).sort(older);
  if(ws.length>5000)throw Error('Слишком большой парк для совместного расчёта. Выберите меньше нарядов.');
  const prices=new Map();
  ws.forEach((w,i)=>{if(!prices.has(w.hours))prices.set(w.hours,ws.length-i);});
  const {g,s,t,links,targets}=network(orders,pools,need,prices);
  const started=Date.now(),weight=ws.length**2+1;
  const mandatory=[];
  for(const id of required)mandatory.push(edge(g,targets.get(id),t,need.get(id)));
  augment(g,s,t,started);
  if(mandatory.some(e=>e.cap))throw Error('Не удалось подтвердить комплектность приоритетных нарядов.');
  for(const o of orders)if(!required.has(o.id)){
    const qty=need.get(o.id);
    edge(g,targets.get(o.id),t,qty,-Math.round(10000/qty)*weight);
  }
  augment(g,s,t,started);
  const out=new Map(orders.map(o=>[o.id,[]]));
  for(const {pool,o,e} of links){
    const offset=pool.offset||0,end=offset+e.original-e.cap;
    if(end>pool.ws.length)throw Error('Нарушен баланс вагонов.');
    out.get(o.id).push(...pool.ws.slice(offset,end));
    pool.offset=end;
  }
  for(const list of out.values())list.sort(older);
  return out;
}

// Only orders sharing actual wagons or a finite station quota compete.
// Preserve cross-queue rerouting inside each connected component.
function components(orders,candidates){
  const parent=new Map(),resource=new Map();
  function root(o){
    while(o!==parent.get(o)){
      parent.set(o,parent.get(parent.get(o)));
      o=parent.get(o);
    }
    return o;
  }
  function link(o,k){
    if(resource.has(k))parent.set(root(o),root(resource.get(k)));
    else resource.set(k,o);
  }
  for(const o of orders){
    const ws=candidates.get(o.id);
    if(!ws.length)continue;
    parent.set(o,o);
    const classes=new Set();
    for(const w of ws){
      link(o,w.number);
      if(o.station)classes.add(category(w.owner));
    }
    for(const type of classes)if(type&&Number.isFinite(o.station[type].remaining))
      link(o,'quota:'+type+':'+o.destKey);
  }
  const groups=new Map();
  for(const o of parent.keys()){
    const k=root(o);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(o);
  }
  return groups.values();
}
export function optimal(orders,candidates,remaining){
  const combined=new Map();
  for(const group of components(orders,candidates)){
    const need=new Map(group.map(o=>[o.id,remaining.get(o.id)]));
    for(const [id,ws] of solve(group,candidates,need))combined.set(id,ws);
  }
  return combined;
}
function solve(orders,candidates,need){
  const locked=[];
  let out=new Map();
  const ranks=[...new Set(orders.map(o=>o.priority))].sort((a,b)=>a-b);
  for(const rank of ranks){
    const tier=orders.filter(o=>o.priority===rank&&candidates.get(o.id).length);
    if(!tier.length)continue;
    const prefix=locked.concat(tier);
    if(prefix.length===1){
      const o=prefix[0];
      out.set(o.id,capped(o,candidates.get(o.id),{innov:allowance(o,'innov'),universal:allowance(o,'universal')}).slice(0,need.get(o.id)));
    }else{
      const pools=stock(prefix,candidates);
      const required=completeSubset(tier,locked,pools,need,candidates);
      out=allocate(prefix,pools,need,required);
    }
    for(const o of tier){
      const n=out.get(o.id).length;
      if(n){need.set(o.id,n);locked.push(o);}
    }
  }
  return out;
}
