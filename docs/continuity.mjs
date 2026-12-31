import {key,ownerKey,awaitingTransfer,innovativeOwner,directionKey,fractionKey} from './rules.mjs?v=24';

export const needsApproval=o=>/^по\s+согласованию[.!]?$/u.test(key(o.owners_raw));
export function approvalOptions(order,report,approved=[]){
  const names=new Map();
  for(const name of approved)names.set(ownerKey(name),name);
  for(const w of report?.wagons||[]){
    if(key(w.kind)!==key(order.kind)||awaitingTransfer(w.owner))continue;
    const k=ownerKey(w.owner);
    if(k&&!names.has(k))names.set(k,innovativeOwner(w.owner)?'ФГК аг':w.owner);
  }
  return [...names.values()].sort((a,b)=>a.localeCompare(b,'ru'));
}

// A row number is local to one spreadsheet. Carry only unambiguous matches.
function indexRows(orders){
  const ids=new Map();
  for(const o of orders){
    if(!o.request)continue;
    const id=JSON.stringify([key(o.request),key(o.order),directionKey(o.destination),
      fractionKey(o.fraction),key(o.kind),key(o.consignee),key(o.railway),o.quantity]);
    ids.set(id,ids.has(id)?null:o);
  }
  return ids;
}
export function nextDispatch(before,after,reviewed,history,sameFile=false){
  const old=indexRows(before?.orders||[]),current=indexRows(after.orders);
  const links=new Map(),approved={};
  function pair(a,b){
    links.set(a.id,b.id);
    if(needsApproval(a)&&needsApproval(b)&&reviewed[a.id]?.length)
      approved[b.id]=[...reviewed[a.id]];
  }
  if(sameFile&&before){
    const same=new Map(before.orders.map(o=>[o.id,o]));
    for(const o of after.orders)if(same.has(o.id))pair(same.get(o.id),o);
  }else{
    for(const [id,b] of current)if(b&&old.get(id))pair(old.get(id),b);
  }
  const matches={};
  for(const [group,oldId] of Object.entries(history.matches||{})){
    if(links.has(oldId))matches[group]=links.get(oldId);
    else if(oldId==='__retired__'||history.retired?.[oldId]?.length)matches[group]='__retired__';
  }
  return {approved,history:{matches,members:history.members||{},pendingGroups:history.pendingGroups||[],
    retired:Object.fromEntries(Object.entries(history.retired||{}).filter(([id])=>links.has(id))
      .map(([id,nums])=>[links.get(id),nums]))}};
}
