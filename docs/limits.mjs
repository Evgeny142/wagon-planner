import {key,ownerKey,quotaKey,awaitingTransfer,fgk,innovativeOwner,onlyUniversal,quotaStation,compatible,ownerCap} from './rules.mjs?v=23';

const escapeRE=s=>s.replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&');
export function category(owner){
  return ownerKey(owner)!==fgk?null:innovativeOwner(owner)?'innov':'universal';
}
function readCap(text,type){
  const root=type==='innov'?'иннов':'универсальн';
  const unit=root+'[а-я.]*';
  const op='(?:не\\s+более|до|максимум|разрешено|можно|лимит)';
  const sep='\\s*[:=—–-]?\\s*';
  const patterns=[
    '(?:'+op+sep+'|(?:^|[\\s;:—–-]))(\\d+)\\s*(?:ваг(?:онов|она|он|\\.)?\\s*)?'+unit,
    unit+'\\s*(?:вагон[а-я.]*\\s*)?(?:'+op+'|[:=—–-])'+sep+'(\\d+)',
  ];
  const values=patterns.flatMap(re=>[...text.matchAll(new RegExp(re,'gu'))].map(m=>Number(m[1])));
  if(type==='innov'&&onlyUniversal(text))return 0;
  if(!values.length)return null;
  return values.some(n=>!Number.isSafeInteger(n)||n>100000)?0:Math.min(...values);
}
// Numeric station allowances are shared by all orders for the destination.
export function stationLimits(dispatch,orders,report){
  const stations=new Map(orders.filter(o=>o.ownerKeys.has(fgk)).map(o=>[quotaStation(o.destination),
    {innov:{limit:null,occupied:0},universal:{limit:null,occupied:0}}]));
  for(const raw of dispatch.notes||[]){
    const note=quotaStation(raw);
    if(!/иннов|универсальн/u.test(note))continue;
    const dests=[...stations.keys()].filter(d=>new RegExp('(?<![\\p{L}\\p{N}])'+escapeRE(d)+'(?![\\p{L}\\p{N}])','u').test(note));
    for(const type of ['innov','universal']){
      const cap=readCap(note,type);
      if(cap==null)continue;
      for(const d of dests){
        const q=stations.get(d)[type];
        q.limit=Math.min(q.limit??Infinity,dests.length===1?cap:0);
      }
    }
  }
  for(const w of report.wagons){
    const type=category(w.owner),s=stations.get(quotaStation(w.direction));
    if(s&&type&&w.direction&&!['порож','отстой'].includes(key(w.cargo)))s[type].occupied++;
  }
  for(const s of stations.values()){
    s.innov.limit??=0;
    for(const q of Object.values(s))q.remaining=Math.max(0,(q.limit??Infinity)-q.occupied);
  }
  return stations;
}
export function localCaps(o){
  const note=key(o.note);
  return {innov:readCap(note,'innov')??Infinity,universal:readCap(note,'universal')??Infinity};
}
export function allowance(o,type){
  return Math.min(o.station?.[type].remaining??(type==='innov'?0:Infinity),o.localCaps[type]);
}
export function isFree(w,outstay){
  const cargo=key(w.cargo);
  return !awaitingTransfer(w.owner)&&key(w.state)==='исправный'&&(cargo==='порож'||outstay&&cargo==='отстой')&&!w.direction&&!!w.path&&!key(w.path).includes('тим');
}
export function canPick(o,w){
  const type=category(w.owner);
  return compatible(o,w)&&ownerCap(o,ownerKey(w.owner))>0&&(!type||allowance(o,type)>0);
}
export function capped(o,ws,limits){
  const out=[],used=new Map(),left={...limits};
  for(const w of ws){
    const k=quotaKey(o,ownerKey(w.owner)),n=used.get(k)??0,type=category(w.owner);
    if(n>=ownerCap(o,k)||type&&left[type]<=0)continue;
    if(type)left[type]--;
    used.set(k,n+1);
    out.push(w);
  }
  return out;
}

// A snapshot records the actual group and the already consumed additional
// quantities. A proposal alone must never consume the next PDF's allowance.
export function ownerProgress(o,assigned,prior,manual){
  const {entries,prepared,mode}=o.ownerLimits;
  const counts=new Map(),numbers={};
  for(const w of assigned){
    const k=quotaKey(o,ownerKey(w.owner));
    counts.set(k,(counts.get(k)??0)+1);
    numbers[w.number]=k;
  }
  const caps=entries.map(e=>Math.min(e.count,counts.get(e.key)??0));
  // A single oversized group can cover a quantified order only when the
  // actual owners cover every requested share. Never propose any extra stock.
  if(assigned.length>o.quantity){
    const covered=entries.every((e,i)=>caps[i]===e.count);
    return {remaining:new Map(entries.map(e=>[e.key,0])),
      error:covered?'':'Объём превышен, но состав по собственникам не соответствует наряду. Требуется сверка.'};
  }
  const required=Math.max(0,assigned.length-prepared);
  let used=null;
  if(mode==='total')used=entries.map(e=>counts.get(e.key)??0);
  else if(manual!=null)used=manual;
  else if(!required)used=entries.map(()=>0);
  else if(prior?.numbers&&prior.used?.length===entries.length&&Object.entries(prior.numbers).every(([num,k])=>numbers[num]===k)){
    const added=assigned.filter(w=>!Object.hasOwn(prior.numbers,w.number));
    used=entries.map((e,i)=>prior.used[i]+added.filter(w=>quotaKey(o,ownerKey(w.owner))===e.key).length);
  }else{
    // Do not infer the original composition. Use counts only if there is
    // exactly one possible distribution of the extra vehicles.
    const total=caps.reduce((a,b)=>a+b,0);
    const lower=caps.map(n=>Math.max(0,required-(total-n)));
    if(total>=required&&lower.every((n,i)=>n===Math.min(required,caps[i])))used=lower;
  }
  const valid=Array.isArray(used)&&used.length===entries.length&&used.every((n,i)=>Number.isInteger(n)&&n>=0&&n<=caps[i])&&
    used.reduce((a,b)=>a+b,0)===required;
  const remaining=new Map(entries.map((e,i)=>[e.key,valid?e.count-used[i]:0]));
  const review=mode==='additional'&&!valid&&required>0?{
    required,prepared,fields:entries.map((e,i)=>({label:e.label,max:caps[i]})),
  }:null;
  const snapshot=valid&&mode==='additional'&&assigned.length>=prepared?{numbers,used}:null;
  const error=valid?'':review?'Сверьте, сколько вагонов каждого собственника уже добавлено сверх исходных '+prepared+'.':
    'Состав собранной группы превышает лимит собственника. Требуется сверка.';
  return {remaining,snapshot,review,error};
}
