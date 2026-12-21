import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,groupId,sameGroup} from '../docs/planner.mjs';
import {freshness,parseStamp,reportTime} from '../docs/timing.mjs';
import {verifyPlan} from '../docs/verify.mjs';
import {calculator} from '../docs/background.mjs';

const order=(id,quantity,owners,note='')=>({id,quantity,owners,note,kind:'ПВ',destination:'А',fraction:'5-20'});
const wagon=(n,owner,direction='',cargo=direction?'Щ5-20':'ПОРОЖ')=>({
  number:String(n).padStart(8,'0'),owner,direction,cargo,hours:200-n,kind:'ПВ',state:'Исправный',path:'5'
});
const a=order('first',1,['А','Б'],'I очередь'),b=order('second',1,['А'],'II очередь');
const two=[wagon(1,'А'),wagon(2,'Б')];
test('swap owners to complete II without taking any volume from I',()=>{
  const plan=makePlan({orders:[b,a]},{wagons:two},['second','first']);
  assert.deepEqual(plan.rows.map(r=>r.wagons.map(w=>w.owner)),[['А'],['Б']]);
  assert.deepEqual(plan.rows.map(r=>r.deficit),[0,0]);
});
test('do not sacrifice a wagon of an incomplete I to complete II',()=>{
  const plan=makePlan({orders:[b,{...a,quantity:3}]},{wagons:two},['first','second']);
  assert.deepEqual(plan.rows.map(r=>r.proposed),[0,2]);
  assert.equal(plan.rows[0].available,0);
});
const mix={...order('m',4,['А','Б']),complex:true,owners_raw:'2 оборудовано + 2: 1 А + 1 Б'};
const group=[wagon(1,'А','А'),wagon(2,'Б','А')];
const more=group.concat(wagon(3,'А','А'));
function progress(assigned,previous={},manual){
  return makePlan({orders:[mix]},{wagons:[...assigned,wagon(5,'А'),wagon(6,'Б')]},['m'],{},{m:mix.owners},[],[],previous,manual?{m:manual}:{});
}
test('additional quotas consumed once by real additions, never by the estimate',()=>{
  const start=progress(group);
  assert.equal(start.rows[0].proposed,2);
  assert.deepEqual(progress(group,start).progress.m.used,[0,0]);
  const next=progress(more,start);
  assert.deepEqual(next.progress.m.used,[1,0]);
  for(const plan of [next,progress(more,next)])assert.deepEqual(plan.rows[0].wagons.map(w=>w.owner),['Б']);
  const done=progress([...more,wagon(4,'Б','А')],next);
  assert.equal(done.rows[0].state,'complete');
});
test('uncertain composition requires confirmation of only the additional wagons',()=>{
  const unknown=progress(more);
  assert.equal(unknown.rows[0].extraReview.required,1);
  assert.equal(unknown.rows[0].proposed,0);
  assert.equal(progress(more,unknown,[1,1]).rows[0].state,'review');
  const ok=progress(more,unknown,[1,0]);
  assert.deepEqual(progress(more,ok).rows[0].wagons.map(w=>w.owner),['Б']);
});
test('a replaced group stays pending through recalculations until an explicit decision',()=>{
  const orders=[order('m',68,['А'])];
  const ws=Array.from({length:68},(_,i)=>wagon(i+1,'А','А(2)'));
  const id=groupId(ws[0]),initial=makePlan({orders},{wagons:ws});
  const newWs=ws.map((w,i)=>i?wagon(i+101,'А','А(2)'):w);
  const recalc=(prev,map={})=>makePlan({orders},{wagons:newWs},[],map,{},[],[],prev);
  const changed=recalc(initial);
  assert.equal(changed.rows[0].state,'review');
  assert.equal(recalc(changed).reviews.length,1);
  assert.equal(recalc(changed,{[id]:'m'}).rows[0].state,'complete');
  assert.equal(sameGroup(initial.members,{[id]:initial.members[id].slice(0,34)},id),false);
  assert.equal(sameGroup(initial.members,{[id]:initial.members[id].slice(0,35)},id),true);
});
const uni='ФГК аг',innov='ФГК ак инновационные';
const fgkOrders=[order('i',1,[uni],'I очередь'),order('ii',4,[uni],'II очередь')];
const fgkStock=[wagon(1,uni,'А(3)','Щ40-70'),wagon(2,innov,'А','Щ40-70'),wagon(3,uni),wagon(4,uni),wagon(5,innov),wagon(6,innov)];
test('deduct both FGK categories from the common station allowance across queues',()=>{
  const dispatch={orders:fgkOrders,notes:['А остаток 2 универсальных и 2 инновационных']};
  const rows=makePlan(dispatch,{wagons:fgkStock},['i','ii']).rows;
  assert.equal(rows[0].universal.occupied,1);
  assert.equal(rows[0].innovation.occupied,1);
  assert.deepEqual(rows.flatMap(r=>r.wagons.map(w=>w.number)).sort(),['00000003','00000005']);
  assert.equal(rows[1].available,1);
  const all=makePlan({...dispatch,notes:['А 0 универсальных 0 инновационных']},{wagons:fgkStock},['i','ii']);
  assert.equal(all.rows.reduce((n,r)=>n+r.proposed,0),0);
});
for(const note of ['0','Только универсальные','инновационных — 0','0 инновационных']){
  test('explicit prohibition in the order overrides station allowance '+note,()=>{
    const r=makePlan({orders:[order('m',5,[uni],note)],notes:['А до 4 инновационных']},{wagons:fgkStock},['m']).rows[0];
    assert.deepEqual(r.wagons.map(w=>w.owner),[uni,uni]);
  });
}
test('clock with omitted year across the new year and stale report check',()=>{
  const dispatch={dates:['31.12.2026 — 02.01.2027']};
  const report={stamp:'Простой вагонов на 1 января 05 час 03 мин'};
  assert.equal(reportTime(dispatch,report),Date.UTC(2027,0,1,5,3));
  assert.equal(freshness(dispatch,report),'');
  assert.match(freshness(dispatch,{stamp:'30.12.2026 21:00'}),/вне периода/);
  assert.equal(parseStamp('31 февраля 11 час 53 мин'),null);
  assert.equal(parseStamp('20 декабря 25 час 53 мин'),null);
});
test('verifier refuses a duplicate, a changed source path and a wrong owner',()=>{
  const o={...b,ownerKeys:new Set(['а'])};
  const run=w=>verifyPlan({orders:[o],report:{wagons:two},rows:[{id:o.id,assigned:0,deficit:0,proposed:1,issues:[],wagons:[w]}],
    assigned:new Map(),selected:new Set([o.id])});
  assert.equal(run(two[0]),true);
  assert.throws(()=>run({...two[0],path:'6'}),/Расхождение/);
  assert.throws(()=>run(two[1]),/Неподходящий/);
  assert.throws(()=>makePlan({orders:[b]},{wagons:[two[0],two[0]]}),/Повтор номера/);
});
test('background queue coalesces pending selections and falls back without Worker',async()=>{
  const jobs=[];
  const calc=calculator(()=>({postMessage(args){jobs.push(args);setTimeout(()=>this.onmessage({data:{result:args[0]}}),5);}}));
  assert.deepEqual(await Promise.all([calc([1]),calc([2]),calc([3])]),[1,null,3]);
  assert.deepEqual(jobs,[[1],[3]]);
  const fallback=calculator(()=>{throw Error('disabled');});
  assert.equal((await fallback([{orders:[a]},{wagons:two},[a.id]])).rows[0].proposed,1);
});
test('a numeric FGK allowance on a single order is reduced by the assigned class',()=>{
  const dispatch={orders:[order('m',6,[uni],'Не более 2 универсальных')]};
  const ws=[wagon(11,uni,'А'),wagon(12,uni),wagon(13,uni)];
  const row=makePlan(dispatch,{wagons:ws},['m']).rows[0];
  assert.equal(row.assigned,1);
  assert.equal(row.proposed,1);
  assert.equal(row.universal.remaining,1);
});
