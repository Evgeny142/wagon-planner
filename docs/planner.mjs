import {key,ownerKey,quotaKey,ownerCap,fgk,onlyUniversal,ownerLimits,quotaStation} from './rules.mjs?v=23';
import {needsApproval} from './continuity.mjs?v=23';
import {groupStart,orderTiming,reportDay,dateStatus,pickPriority,strictDistance} from './timing.mjs?v=23';
import {matchGroups} from './groups.mjs?v=23';
import {stationLimits,category,localCaps,isFree,canPick,capped,ownerProgress} from './limits.mjs?v=23';
import {older,optimal} from './allocation.mjs?v=23';
import {verifyPlan} from './verify.mjs?v=23';
export {groupId,formatGroupDirection,matchedDestination,reportGroupMembers,sameGroup} from './groups.mjs?v=23';
const get=(m,k,d=[])=>m.has(k)?m.get(k):d;
const push=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
export function makePlan(dispatch,report,selected=[],mappings={},reviewed={},holds=[],completed=[],previous={},confirmedCounts={}){
  const day=reportDay(dispatch,report);
  const orders=[],issues=new Map(),notices=new Map(),fold=new Set(holds),selectedSet=new Set(selected),removed=new Set(completed);
  for(const raw of dispatch.orders){
    const o={...raw,reviewedOwners:Object.hasOwn(reviewed,raw.id),ownerKeys:new Set((reviewed[raw.id]||raw.owners).map(ownerKey).filter(Boolean)),ownerLimits:ownerLimits(raw.owners_raw,raw.quantity)};
    if(o.ownerLimits?.automatic)o.complex=false;
    o.timing=raw.timing??orderTiming(raw);
    o.groupStart=groupStart(o,day);
    if(needsApproval(o)){
      o.ownerKeys=new Set((reviewed[o.id]||[]).map(ownerKey).filter(Boolean));
      o.awaitingApproval=!o.ownerKeys.size;
      if(o.awaitingApproval)push(issues,o.id,'Ожидает согласования собственников.');
    }
    o.dateStatus=dateStatus(o.timing,day);
    o.priority=pickPriority(o);
    o.strictDistance=strictDistance(o.timing,day);
    if(o.ownerLimits?.mode==='unresolved'){
      push(issues,o.id,'Не удалось однозначно прочитать количества по собственникам. Проверьте исходную разнарядку.');o.pickCaps=new Map();
    }else if(o.ownerLimits){
      const keys=new Set(o.ownerLimits.labels?.map(ownerKey)??o.ownerLimits.entries.map(e=>e.key));
      if(keys.size!==o.ownerKeys.size||[...keys].some(k=>!o.ownerKeys.has(k))){
        push(issues,o.id,'Сверенные собственники не совпадают с количествами в разнарядке.');o.invalidOwnerReview=true;
      }
    }
    if(!o.ownerKeys.size&&!o.awaitingApproval)push(issues,o.id,'Не заданы допустимые собственники.');
    if(o.complex&&!o.reviewedOwners&&!o.ownerLimits?.entries)push(issues,o.id,'Сверьте составное поле собственников и индивидуальные ограничения.');
    if(fold.has(o.id))push(issues,o.id,'Ранее собранная группа исчезла из отчёта. Проверьте, актуален ли наряд.');
    o.typeLimits=localCaps(o);
    orders.push(o);
  }
  const {assigned,reviews,resolved,matches,members,pendingGroups,retired}=matchGroups(orders,report,mappings,issues,notices,removed,previous);
  const active=orders.filter(o=>!removed.has(o.id));
  const stations=stationLimits(dispatch,orders,report),progress={};
  const remaining=new Map(active.map(o=>[o.id,Math.max(0,o.quantity-get(assigned,o.id).length)]));
  for(const o of active){
    o.kindKey=key(o.kind);
    o.destKey=quotaStation(o.destination);
    o.station=stations.get(o.destKey);
    o.localCaps={};
    for(const type of ['innov','universal']){
      const used=get(assigned,o.id).filter(w=>category(w.owner)===type).length;
      o.localCaps[type]=Math.max(0,o.typeLimits[type]-used);
    }
    if(!o.ownerLimits?.entries)continue;
    const ws=get(assigned,o.id);
    // Parsed quantities allow directed stock to be reconciled automatically.
    // Still ask for confirmation before picking free stock for a complex row.
    if(o.complex&&!o.reviewedOwners&&ws.length<o.quantity)
      push(issues,o.id,'Сверьте составное поле собственников и индивидуальные ограничения.');
    const status=ownerProgress(o,ws,previous?.progress?.[o.id],confirmedCounts[o.id]);
    o.pickCaps=status.remaining;
    if(o.invalidOwnerReview)for(const k of o.pickCaps.keys())o.pickCaps.set(k,0);
    if(status.error)push(issues,o.id,status.error);
    if(status.snapshot)progress[o.id]=status.snapshot;
    if(status.review&&o.reviewedOwners&&!o.invalidOwnerReview)o.extraReview=status.review;
    if(o.ownerLimits.mode==='additional'&&ws.length<o.ownerLimits.prepared)
      push(notices,o.id,'В отчёте собрано меньше первоначально оборудованного объёма. Подбор ограничен указанными количествами.');
  }
  for(const o of active){
    if(!remaining.get(o.id))continue;
    const label=o.timing.strictLabel;
    if(o.dateStatus==='early')push(notices,o.id,label+'. По дате PDF срок ещё не наступил. Подбор доступен заранее.');
    if(o.dateStatus==='late')push(notices,o.id,label+'. По дате PDF срок прошёл. Подбор остаётся доступным.');
    if(o.dateStatus==='unknown')push(notices,o.id,'Не удалось проверить строгую дату. Сверьте примечание и дату PDF. Подбор остаётся доступным.');
  }
  const free=report.wagons.filter(w=>isFree(w,dispatch.outstay_allowed)).sort(older);
  const candidates=new Map(active.map(o=>[o.id,remaining.get(o.id)?free.filter(w=>canPick(o,w)):[]]));
  const selectedOrders=active.filter(o=>selectedSet.has(o.id)&&!get(issues,o.id).length&&remaining.get(o.id));
  const allocation=optimal(selectedOrders,candidates,remaining);
  const pickedBy=new Map(),spent=new Map();
  for(const o of selectedOrders){
    o.spent={innov:0,universal:0};
    if(!spent.has(o.destKey))spent.set(o.destKey,{innov:0,universal:0});
    for(const w of get(allocation,o.id)){
      pickedBy.set(w.number,o.id);
      const type=category(w.owner);
      if(type){o.spent[type]++;spent.get(o.destKey)[type]++;}
    }
  }
  const rows=active.map(o=>{
    const id=o.id,actual=get(assigned,id).length,problem=get(issues,id),selected=selectedSet.has(id);
    const surplus=Math.max(0,actual-o.quantity);
    if(surplus)push(notices,id,'Сверх плана +'+surplus);
    const left={},info={};
    for(const type of ['innov','universal']){
      const q=o.station?.[type];
      const other=(spent.get(o.destKey)?.[type]||0)-(o.spent?.[type]||0);
      left[type]=Math.min(o.localCaps[type],Math.max(0,(q?.remaining??0)-other));
      if(!q||!o.ownerKeys.has(fgk))continue;
      if(q.limit!=null||Number.isFinite(o.localCaps[type]))info[type]={limit:q.limit,occupied:q.occupied,remaining:left[type]};
      if(q.limit!=null&&q.occupied>q.limit||get(assigned,id).filter(w=>category(w.owner)===type).length>o.typeLimits[type])
        push(notices,id,'В отчёте уже есть '+(type==='innov'?'инновационные':'универсальные')+' вагоны ФГК сверх разрешения. Проверьте оборудованные группы.');
    }
    const c=candidates.get(id).filter(w=>(!pickedBy.has(w.number)||pickedBy.get(w.number)===id)
      &&(!category(w.owner)||left[category(w.owner)]>0));
    const pool=capped(o,c,left);
    const proposed=selected?get(allocation,id):!problem.length?pool.slice(0,remaining.get(id)):[];
    const possible=actual+proposed.length;
    const innovation=info.innov?{...info.innov,onlyUniversal:onlyUniversal(o.note)}:null;
    const ownerCaps=o.ownerLimits?.entries?.map(e=>({label:e.label,limit:ownerCap(o,e.key),picked:proposed.filter(w=>quotaKey(o,ownerKey(w.owner))===e.key).length}))??null;
    return {id,awaitingApproval:!!o.awaitingApproval,dateStatus:o.dateStatus,assigned:actual,surplus,available:pool.length,proposed:proposed.length,innovation,universal:info.universal??null,extraReview:o.extraReview,ownerCaps,current_pct:Math.min(100,Math.round(1000*actual/o.quantity)/10),
      possible_pct:problem.length?null:Math.min(100,Math.round(1000*possible/o.quantity)/10),deficit:problem.length?null:Math.max(0,o.quantity-possible),
      state:problem.length?'review':!remaining.get(id)?'complete':possible===o.quantity?'possible':proposed.length?'partial':'short',
      issues:[...new Set(problem)],notices:[...new Set(get(notices,id))],
      // Forecast numbers never enter the joint allocation. The preview
      // uses the remaining pool after station and ownership limits.
      wagons:selected?proposed:[],forecast:selected?[]:proposed.map(w=>w.number),matching:selected?c:pool};
  });
  verifyPlan({orders:active,report,rows,selected:selectedSet,assigned,stations,outstay:dispatch.outstay_allowed});
  return {rows,reviews,resolved,matches,members,pendingGroups,retired,progress,report_count:report.wagons.length,empty_count:report.wagons.filter(w=>key(w.cargo)==='порож'&&key(w.state)==='исправный'&&key(w.kind)==='пв').length,
    outstay_count:report.wagons.filter(w=>key(w.cargo)==='отстой'&&key(w.state)==='исправный'&&key(w.kind)==='пв').length};
}
