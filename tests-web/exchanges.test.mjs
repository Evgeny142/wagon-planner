import test from 'node:test';
import assert from 'node:assert/strict';
import {exchangeMenus,changeGroup,carryAssignments} from '../docs/exchanges.mjs';
import {groupId,makePlan,reportGroupMembers} from '../docs/planner.mjs';

const order=(id,quantity=10,extra={})=>({id,quantity,request:'12345678',order:'Наряд',owners:['А'],destination:'Пункт',kind:'ПВ',fraction:'5-20',...extra});
const wagon=(n,group,owner='А')=>({number:String(10000000+n),owner,hours:100-n,kind:'ПВ',state:'Исправный',station:'Ст',path:'5',
  direction:group==null?'':group?'Пункт('+group+')':'Пункт',cargo:group==null?'ПОРОЖ':'Щ5-20'});
function sample(){
  let i=0;
  const wagons=[10,10,10,10,9].flatMap((n,g)=>Array.from({length:n},()=>wagon(++i,g)));
  const orders=[10,10,10,10,13].map((n,i)=>order(String(i),n));
  return {orders,wagons};
}
function run({orders,wagons},selected=[],edit={},previous={},completed=[]){
  const plan=makePlan({orders,notes:[]},{wagons},selected,edit.mappings,{},[],completed,{...previous,matches:edit.matches??previous.matches});
  return {plan,menus:exchangeMenus(orders.filter(o=>!completed.includes(o.id)),plan)};
}
test('exchange two groups in a five-row dispatch, recalculate and release both ends',()=>{
  const data=sample();
  data.wagons.push(wagon(90),wagon(91));
  const {plan,menus}=run(data,['1','4']);
  const menu=menus.get('1');
  assert.equal(menus.size,5);
  assert.deepEqual(menu.choices.map(g=>g.direction),['Пункт','Пункт(1)','Пункт(2)','Пункт(3)','Пункт(4)']);
  const edit=changeGroup(menu,'1',menu.choices[4].id,plan,{},{});
  const after=run(data,['1','4'],edit,plan);
  assert.deepEqual(after.plan.rows.map(r=>r.assigned),[10,9,10,10,10]);
  assert.deepEqual(after.plan.rows.map(r=>r.proposed),[0,1,0,0,1]);
  assert.equal(after.plan.rows[4].deficit,2);
  assert.equal(new Set(after.plan.rows.flatMap(r=>r.wagons.map(w=>w.number))).size,2);
  assert.equal(after.plan.resolved.filter(g=>g.manual).length,2);
  assert.equal(after.menus.get('4').choices.length,5);
  const reset=changeGroup(after.menus.get('4'),'4','',after.plan,edit.mappings,edit.origins);
  assert.deepEqual(reset.mappings,{});
  assert.deepEqual(run(data,[],reset,after.plan).plan.matches,plan.matches);
});
test('releasing a chain preserves a separate manual swap on the same destination',()=>{
  const data=sample();
  let {plan,menus}=run(data),edit={mappings:{},origins:{}};
  for(const [a,b] of [['1','4'],['0','2'],['3','1']]){
    edit=changeGroup(menus.get(a),a,menus.get(b).current.id,plan,edit.mappings,edit.origins);
    ({plan,menus}=run(data,[],edit,plan));
  }
  const reset=changeGroup(menus.get('4'),'4','',plan,edit.mappings,edit.origins);
  assert.deepEqual(Object.values(reset.mappings).sort(),['0','2']);
  const after=run(data,[],reset,plan);
  assert.equal(after.menus.get('0').current.direction,'Пункт(2)');
  assert.equal(after.menus.get('4').current.count,9);
});
test('manual choices and their reset follow wagon numbers when PDF indexes change',()=>{
  const data=sample(),{plan,menus}=run(data);
  const edit=changeGroup(menus.get('1'),'1',menus.get('4').current.id,plan,{},{});
  const after=run(data,[],edit,plan);
  const next={...data,wagons:data.wagons.map(w=>({...w,direction:w.direction.replace('(4)','(12)')}))};
  const carried=carryAssignments(after.plan.members,reportGroupMembers(next),edit.mappings,edit.origins);
  const updated=run(next,[],carried,after.plan);
  assert.equal(updated.menus.get('1').current.direction,'Пункт(12)');
  assert.equal(updated.menus.get('1').current.manual,true);
  assert.deepEqual(changeGroup(updated.menus.get('1'),'1','',updated.plan,carried.mappings,carried.origins).mappings,{});
  const changed=next.wagons.map((w,i)=>i<40?w:{...w,number:String(20000000+i)});
  const dropped=carryAssignments(updated.plan.members,reportGroupMembers({wagons:changed}),carried.mappings,carried.origins);
  assert.ok(!Object.hasOwn(dropped.mappings,groupId(changed.at(-1))));
});
test('no inline exchange with a different request, archived row, incompatible owner, oversized or prohibited return group',()=>{
  const orders=[order('a',2),order('b',2)];
  const wagons=[wagon(1,0),wagon(2,0),wagon(3,1),wagon(4,1)];
  assert.equal(run({orders,wagons},[],{},{},['a']).menus.size,0);
  assert.equal(run({orders:[orders[0],{...orders[1],request:'87654321'}],wagons}).menus.size,0);
  const mixed=[wagon(1,0,'Б'),wagon(2,0,'Б'),...wagons.slice(2)];
  assert.equal(run({orders:[{...orders[0],owners:['А','Б']},orders[1]],wagons:mixed}).menus.size,0);
  assert.equal(run({orders:[order('a',3),orders[1]],wagons:[...wagons,wagon(5,0)]}).menus.size,0);
  const fgk=orders.map((o,i)=>({...o,owners:['ФГК аг'],note:i?'Только универсальные':''}));
  const stock=wagons.map((w,i)=>({...w,owner:i<2?'ФГК аг иннов':'ФГК аг'}));
  assert.equal(run({orders:fgk,wagons:stock}).menus.size,0);
});
test('an empty row accepts one group without duplicating it or selecting an order',()=>{
  const data={orders:[order('a'),order('b')],wagons:[wagon(1,0)]};
  const {menus,plan}=run(data);
  const [id,menu]=[...menus].find(([,m])=>!m.current);
  const edit=changeGroup(menu,id,menu.choices[0].id,plan,{},{});
  const after=run(data,[],edit,plan);
  assert.equal(after.plan.rows.find(r=>r.id===id).assigned,1);
  assert.equal(after.plan.rows.reduce((n,r)=>n+r.assigned,0),1);
  assert.equal(after.plan.rows.flatMap(r=>r.wagons).length,0);
});
test('a single row, conflicting review or multiple groups per row stay in the regular review workflow',()=>{
  const orders=[order('a'),order('b')];
  const wagons=[wagon(1,0),wagon(2,1),wagon(3,2)];
  const manual={[groupId(wagons[0])]:'a',[groupId(wagons[1])]:'a',[groupId(wagons[2])]:'b'};
  const {plan,menus}=run({orders,wagons},[],{mappings:manual});
  assert.equal(plan.rows[0].assigned,2);
  assert.equal(menus.size,0);
  assert.equal(run({orders:[orders[0]],wagons:[wagons[0]]}).menus.size,0);
  const old=run({orders,wagons:wagons.slice(0,2)});
  const changed=run({orders,wagons:[wagon(99,0),wagon(2,1)]},[],{},old.plan);
  assert.ok(changed.plan.reviews.length);
  assert.equal(changed.menus.size,0);
});
test('unknown group IDs and the current group leave the plan untouched',()=>{
  const {menus,plan}=run(sample());
  const menu=menus.get('1');
  const copy=structuredClone(plan.matches);
  for(const id of ['unknown',menu.current.id])assert.equal(changeGroup(menu,'1',id,plan,{},{}),null);
  assert.deepEqual(plan.matches,copy);
});

test('inline group control prints just the index and keeps unnumbered and unassigned states accessible',async t=>{
  const {groupPicker}=await import('../docs/picker.mjs');
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:{addEventListener(){}},configurable:true});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'window',previous);else delete globalThis.window;});
  const {label}=groupPicker({addEventListener(){}},s=>s,()=>{});
  const station=order('a');
  const display=current=>label(station,{current},station.destination,station.request);
  const number=html=>html.match(/<button[^>]*>([^<]*)<\/button>/u)?.[1];
  assert.equal(number(display({direction:'Пункт(12)',count:4,manual:true})),'12');
  assert.equal(number(display({direction:'Пункт(2)',count:4})),'2');
  const plain=display({direction:'Пункт',count:10}),empty=display(undefined);
  assert.equal(number(plain),'');assert.equal(number(empty),'');
  assert.match(plain,/без номера/u);assert.match(empty,/не назначена/u);
  assert.doesNotMatch(label(station,undefined,'Пункт',''),/<button/u);
});
