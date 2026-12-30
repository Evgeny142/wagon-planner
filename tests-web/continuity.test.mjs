import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,groupId,matchedDestination} from '../docs/planner.mjs';
import {nextDispatch,approvalOptions} from '../docs/continuity.mjs';
globalThis.location={pathname:'/test'};
const {historyOf}=await import('../docs/session.mjs');
const order=(id,date,extra={})=>({id,load_date:date,request:id,order:'А',destination:'Станция',fraction:'5-20',
  owners:['А'],owners_raw:'А',kind:'ПВ',quantity:2,...extra});
const wagon=(n,direction='',owner='А')=>({number:String(10000000+n),owner,direction,cargo:direction?'Щ5-20':'ПОРОЖ',hours:100-n,kind:'ПВ',state:'Исправный',path:'5'});
const run=(orders,wagons,opts={})=>makePlan({orders,dates:['30.12.2026']},{wagons,stamp:'30.12.2026'},orders.map(o=>o.id),
  opts.mappings||{},opts.reviewed||{},[],opts.completed||[],opts.previous||{});
const pending=order('p','11.01',{owners_raw:'По согласованию',owners:['По согласованию']});
const first=order('first','отправка 30.12',{note:'строго 30.12'});
const second=order('second','11–13.01');
const third=order('third','17-19.01');
const orders=[third,second,first];
const a=[wagon(1,'Станция'),wagon(2,'Станция')],b=[wagon(3,'Станция(1)')],c=[wagon(4,'Станция')];
test('pending orders never reserve or claim stock, including after revocation',()=>{
  const stock=[wagon(5),wagon(6,'','Б')];
  let p=run([pending,second],stock);
  assert.deepEqual(p.rows.map(r=>r.proposed),[0,1]);
  assert.ok(p.rows[0].awaitingApproval);
  assert.equal(run([pending],a).rows[0].assigned,0);
  p=run([pending],stock,{reviewed:{p:['А','Б']}});
  assert.equal(p.rows[0].proposed,2);
  const updated=run([pending],stock,{reviewed:{p:['Б']},previous:p});
  assert.deepEqual(updated.rows[0].wagons.map(w=>w.owner),['Б']);
  assert.equal(run([pending],stock,{previous:updated}).rows[0].proposed,0);
});
test('approval list preserves absent names, merges aliases and excludes unreleased transfers',()=>{
  const wagons=['СНК Холдинг','СНК-Холдинг','СОБ КЛ (СНК)','ФГК аг иннов','ФГК аг'].map((name,i)=>wagon(i,'',name));
  const options=approvalOptions(pending,{wagons},['Б']);
  assert.deepEqual(options,['Б','СНК Холдинг','ФГК аг']);
});
test('approvals follow unique order references through reordering, never row position',()=>{
  const move=(orders,old=[pending])=>nextDispatch({orders:old},{orders},{p:['А']},{matches:{g:'p'}});
  const moved={...pending,id:'new'};
  assert.deepEqual(move([{...second,id:'p'},moved]).approved,{new:['А']});
  assert.equal(move([moved]).history.matches.g,'new');
  assert.deepEqual(move([moved,{...moved,id:'other'}]).approved,{});
  assert.deepEqual(move([moved],[pending,{...pending,id:'other'}]).approved,{});
  for(const change of [{request:''},{request:'x'},{order:'x'},{destination:'x'},{fraction:'8-16'},{quantity:3},{owners_raw:'Б'}])
    assert.deepEqual(move([{...moved,...change}]).approved,{});
});
test('chronological matching uses ordinary ranges and strict dates across New Year',()=>{
  const r=run(orders,[...b,...a]);
  assert.equal(r.matches[groupId(a[0])],'first');
  assert.equal(r.matches[groupId(b[0])],'second');
  assert.equal(run([third,second],c).matches[groupId(c[0])],'second');
  assert.equal(run([third,second,order('past','28-29.12')],c).matches[groupId(c[0])],'past');
  assert.equal(run([third,second,order('earlier','28.12',{owners:['Б']})],c).matches[groupId(c[0])],'second');
});
test('archive protects the old group and releases its label, with or without a gap',()=>{
  const original=run(orders,[...a,...b]);
  const next=run(orders,[...a,...b],{completed:['first'],previous:historyOf(original)});
  assert.equal(next.matches[groupId(a[0])],'first');
  assert.equal(next.matches[groupId(b[0])],'second');
  const gap=run(orders,b,{completed:['first'],previous:historyOf(next)});
  for(const previous of [next,gap]){
    const p=run(orders,[...c,...b],{completed:['first'],previous:historyOf(previous)});
    assert.equal(p.matches[groupId(c[0])],'third');
    assert.equal(p.matches[groupId(b[0])],'second');
    assert.equal(matchedDestination(second,p.resolved),'Станция 1');
    assert.equal(p.reviews.length,0);
    const again=run(orders,[...c,...b],{completed:['first'],previous:historyOf(p)});
    assert.deepEqual(again.matches,p.matches);
  }
  const partial=run(orders,[a[0],...c],{completed:['first'],previous:next});
  assert.equal(partial.reviews.length,1);
});
test('a completed order drops out of the next sheet before the PDF changes',()=>{
  const original=run(orders,[...a,...b]);
  const archived=run(orders,[...a,...b],{completed:['first'],previous:historyOf(original)});
  const remaining=[third,second];
  const carry=nextDispatch({orders},{orders:remaining},{},historyOf(archived));
  const unchanged=run(remaining,[...a,...b],{previous:carry.history});
  assert.equal(unchanged.rows[0].assigned,0);
  assert.equal(unchanged.rows[1].assigned,1);
  for(const previous of [carry.history,historyOf(unchanged)]){
    const fresh=run(remaining,[...c,...b],{previous});
    assert.equal(fresh.matches[groupId(c[0])],'third');
    assert.equal(fresh.matches[groupId(b[0])],'second');
    assert.equal(fresh.reviews.length,0);
  }
});
