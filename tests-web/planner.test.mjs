import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,groupId} from '../docs/planner.mjs';
import {fractionKey,ownerParts,readOrders} from '../docs/importers.mjs';
import sax from '../docs/vendor/sax.js';

const order=(id,quantity,owners,destination='Пункт А',fraction='5-20',priority=4)=>({id,quantity,owners,destination,fraction,priority,kind:'ПВ',complex:false});
const wagon=(n,owner,hours,direction='',cargo='ПОРОЖ',state='Исправный',path='1')=>({number:String(n).padStart(8,'0'),owner,hours,direction,cargo,state,path,station:'Станция',kind:'ПВ'});
const plan=(orders,wagons,selected,opts={})=>makePlan({orders,outstay_allowed:!!opts.outstay},{wagons},selected,opts.mappings||{},opts.reviewed||{},opts.holds||[],opts.completed||[]);

test('strict owner, oldest and serviceable empty wagons only',()=>{
  const r=plan([order('a',2,['А'])],[wagon(1,'А',10),wagon(2,'А',50),wagon(3,'А',100),wagon(4,'Б',2000),wagon(5,'А',3000,'','ПОРОЖ','Брак'),wagon(6,'А',4000,'Пункт А')],['a']).rows[0];
  assert.deepEqual(r.wagons.map(w=>w.number),['00000003','00000002']);assert.equal(r.possible_pct,100);
});
test('joint assignment reroutes shared wagons to complete both orders',()=>{
  const r=plan([order('a',2,['А','Б']),order('b',2,['А'])],[wagon(1,'А',100),wagon(2,'А',80),wagon(3,'Б',10),wagon(4,'Б',8)],['a','b']).rows;
  assert.deepEqual(r.map(x=>x.proposed),[2,2]);assert.equal(new Set(r.flatMap(x=>x.wagons.map(w=>w.number))).size,4);
  assert.deepEqual([...new Set(r[0].wagons.map(w=>w.owner))],['Б']);
});
test('full order before partial',()=>{
  const r=plan([order('a',3,['А']),order('b',2,['А'])],[wagon(1,'А',9),wagon(2,'А',20)],['a','b']).rows;
  assert.deepEqual(r.map(x=>x.proposed),[0,2]);
});
test('current and remaining quantity',()=>{
  const r=plan([order('a',3,['А'])],[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',100)],['a']).rows[0];
  assert.deepEqual([r.assigned,r.proposed,r.deficit],[1,1,1]);
});
test('ambiguous group requires confirmation',()=>{
  const os=[order('a',2,['А']),order('b',2,['А'])],ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',100)];
  assert.ok(plan(os,ws,['a','b']).rows.every(x=>x.state==='review'));
  const r=plan(os,ws,['a','b'],{mappings:{[groupId(ws[0])]:'a'}}).rows;
  assert.equal(r.reduce((s,x)=>s+x.assigned,0),1);assert.equal(r.reduce((s,x)=>s+x.proposed,0),1);
});
test('outstay only with permission, unloading excluded',()=>{
  const os=[order('a',3,['А'])],ws=[wagon(1,'А',10,'','ОТСТОЙ'),wagon(2,'А',100,'','ПОРОЖ','Исправный','ТИМ1'),wagon(3,'А',4)];
  assert.equal(plan(os,ws,['a']).rows[0].proposed,1);assert.equal(plan(os,ws,['a'],{outstay:true}).rows[0].proposed,2);
});
test('explicit priority tier',()=>{
  const os=[order('a',3,['А'],'Пункт А','5-20',1),order('b',2,['А'],'Пункт А','5-20',2)];
  assert.deepEqual(plan(os,[wagon(1,'А',20),wagon(2,'А',10)],['a','b']).rows.map(r=>r.proposed),[2,0]);
});
test('completed group disappearance hold',()=>{
  const r=plan([order('a',1,['А'])],[wagon(1,'А',100)],['a'],{holds:['a']}).rows[0];
  assert.equal(r.state,'review');assert.equal(r.proposed,0);
});
test('completed orders are excluded from output and joint allocation even when selected',()=>{
  const os=[order('a',1,['А']),order('b',2,['А'])],ws=[wagon(1,'А',30),wagon(2,'А',20)];
  const r=plan(os,ws,['a','b'],{completed:['a']});
  assert.deepEqual(r.rows.map(x=>[x.id,x.proposed]),[['b',2]]);
  assert.equal(plan(os,ws,['a','b'],{completed:['a','b']}).rows.length,0);
  assert.equal(plan(os,ws,['a']).rows[0].proposed,1);
});
test('archived group cannot be automatically assigned to another similar order',()=>{
  const os=[order('a',1,['А']),order('b',1,['А'])],ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',30)];
  const pending=plan(os,ws,['b'],{completed:['a']});
  assert.equal(pending.rows[0].state,'review');
  assert.equal(pending.rows[0].assigned,0);
  assert.equal(pending.reviews[0].options.find(o=>o.id==='a').completed,true);
  const r=plan(os,ws,['b'],{completed:['a'],mappings:{[groupId(ws[0])]:'a'}});
  assert.equal(r.rows[0].assigned,0);assert.equal(r.rows[0].proposed,1);
  const restored=plan(os,ws,['a','b'],{mappings:{[groupId(ws[0])]:'a'}});
  assert.equal(restored.rows[0].state,'complete');
});
test('groups belonging only to completed orders do not need review',()=>{
  const os=[order('a',1,['А']),order('b',1,['Б'],'Пункт Б')],ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'Б',20)];
  const r=plan(os,ws,['b'],{completed:['a']});
  assert.equal(r.reviews.length,0);assert.equal(r.rows[0].proposed,1);
});
test('normalization',()=>{
  assert.equal(fractionKey('Щ5/20'),fractionKey('5–20'));
  assert.equal(fractionKey('0-20 (БХ)'),fractionKey('БХ'));
  assert.deepEqual(ownerParts('5 ваг. оборудовано + 3: 2 Оператор А + 1 Оператор Б (подход)'),{owners:['Оператор А','Оператор Б'],complex:true});
});
test('chooses 3 feasible full orders instead of 2 incompatible ones',()=>{
  const os=[order('one',2,['А']),order('two',2,['А','Б']),order('three',1,['Б']),order('four',1,['В'])],ws=[wagon(1,'А',20),wagon(2,'А',10),wagon(3,'Б',100),wagon(4,'В',50)];
  const r=plan(os,ws,os.map(o=>o.id)).rows;assert.equal(r.filter(x=>x.state==='possible').length,3);assert.equal(r.reduce((s,x)=>s+x.proposed,0),4);
});
test('invalid file rejected',async()=>{
  await assert.rejects(readOrders(new Uint8Array([0,1,2]),'bad.ods',sax),/архив/i);
});
