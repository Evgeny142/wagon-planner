import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,groupId,sameGroup,formatGroupDirection,matchedDestination} from '../docs/planner.mjs';
import {fractionKey,ownerParts,readOrders,ownerKey,innovativeOwner} from '../docs/importers.mjs';
import sax from '../docs/vendor/sax.js';

const order=(id,quantity,owners,destination='Пункт А',fraction='5-20',priority=4)=>({id,quantity,owners,destination,fraction,priority,kind:'ПВ',complex:false});
const wagon=(n,owner,hours,direction='',cargo='ПОРОЖ',state='Исправный',path='1')=>({number:String(n).padStart(8,'0'),owner,hours,direction,cargo,state,path,station:'Станция',kind:'ПВ'});
const plan=(orders,wagons,selected,opts={})=>makePlan({orders,outstay_allowed:!!opts.outstay,notes:opts.notes||[]},{wagons},selected,opts.mappings||{},opts.reviewed||{},opts.holds||[],opts.completed||[],opts.previous||{});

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
const twin=(id,quantity=2,request='12345678',extra={})=>({...order(id,quantity,['А']),request,order:'Наряд',...extra});
const assignedWagon=(n,i)=>wagon(n,'А',10,'Пункт А('+i+')','Щ5/20');
test('identical orders get separate loaded groups automatically',()=>{
  const os=[twin('a'),twin('b'),twin('c')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,os.map(o=>o.id));
  assert.equal(r.reviews.length,0);
  assert.deepEqual(r.rows.map(x=>x.assigned),[2,2,0]);
  assert.equal(new Set(Object.values(r.matches)).size,2);
});
test('repeated rows collapse into one choice; different requests still need confirmation',()=>{
  const os=[twin('a'),twin('b'),twin('c',2,'87654321')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,2);
  assert.deepEqual(r.reviews[0].options.map(x=>x.count).sort(),[1,2]);
  const first=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'a'}});
  assert.deepEqual(first.rows.map(x=>x.assigned),[2,0,0]);
  assert.ok(first.reviews[0].options.every(x=>!x.ids.includes('a')));
  const second=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'c'}});
  assert.deepEqual(second.rows.map(x=>x.assigned),[2,0,2]);
  assert.equal(second.reviews.length,0);
});
test('same request but different order terms are not collapsed',()=>{
  const os=[twin('a',2,'12345678',{note:'Согласовать'}),twin('b',2,'12345678',{note:'Обычный'})],ws=[assignedWagon(1,1),assignedWagon(2,1)];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,1);
  assert.equal(r.reviews[0].options.length,2);
});
test('completed identical rows remain separate from active choices',()=>{
  const os=[twin('a'),twin('b'),twin('c')],ws=[assignedWagon(1,1),assignedWagon(2,1)];
  const r=plan(os,ws,[],{completed:['a']});
  assert.equal(r.reviews.length,1);
  assert.deepEqual(r.reviews[0].options.map(x=>[x.completed,x.count]),[[false,2],[true,1]]);
});
test('manual choices reserve capacity before automatic matching',()=>{
  const os=[twin('a'),twin('b')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,[],{mappings:{[groupId(ws[2])]:'a'}});
  assert.equal(r.matches[groupId(ws[2])],'a');assert.equal(r.matches[groupId(ws[0])],'b');
  assert.equal(r.reviews.length,0);
});
test('competing groups exceeding capacity are not automatically attributed',()=>{
  const os=[twin('a')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,2);assert.equal(r.rows[0].assigned,0);
  const confirmed=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'a'}});
  assert.equal(confirmed.rows[0].state,'complete');
  assert.equal(confirmed.reviews[0].options.length,0);
});
test('same-family partial groups occupy separate unused rows',()=>{
  const os=[twin('a'),twin('b')],ws=[assignedWagon(1,1),assignedWagon(2,2)];
  const r=plan(os,ws,[]);
  assert.deepEqual(r.rows.map(x=>x.assigned),[1,1]);
});
test('a mixed-owner group is never attributed automatically',()=>{
  const os=[twin('a')],ws=[assignedWagon(1,1),wagon(2,'Б',10,'Пункт А(1)','Щ5/20')];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,1);assert.equal(r.rows[0].assigned,0);
  assert.equal(r.reviews[0].options[0].eligible,1);
  const confirmed=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'a'}});
  assert.equal(confirmed.rows[0].assigned,1);assert.equal(confirmed.rows[0].notices.length,1);
});
test('same group retains row on PDF refresh, but reused group number alone proves nothing',()=>{
  const os=[twin('a'),twin('b')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,[]);
  const next=plan(os,ws.slice(2),[],{previous:r});
  assert.equal(next.matches[groupId(ws[2])],'b');assert.deepEqual(next.rows.map(x=>x.assigned),[0,2]);
  const replaced=plan(os,[assignedWagon(9,2),assignedWagon(10,2)],[],{previous:r});
  assert.equal(sameGroup(r.members,replaced.members,groupId(ws[2])),false);
  assert.equal(replaced.matches[groupId(ws[2])],'a');
});
test('confirmed report group index is displayed without modifying the source order',()=>{
  const o=twin('a',2,'12345678',{destination:'ТОБОЛЬСК'});
  const ws=[wagon(1,'А',10,'ТОБОЛЬСК(1)','Щ5/20'),wagon(2,'А',10,'ТОБОЛЬСК(1)','Щ5/20')];
  assert.equal(matchedDestination(o,[]),'ТОБОЛЬСК');
  const r=plan([o],ws,[]);
  assert.equal(matchedDestination(o,r.resolved),'ТОБОЛЬСК 1');
  assert.equal(o.destination,'ТОБОЛЬСК');
  const ignored=plan([o],ws,[],{mappings:{[groupId(ws[0])]:'__ignore__'}});
  assert.equal(matchedDestination(o,ignored.resolved),'ТОБОЛЬСК');
  assert.equal(formatGroupDirection('ТОБОЛЬСК ( 3 )'),'ТОБОЛЬСК 3');
  assert.equal(matchedDestination(o,[{chosen:'a',direction:'ТОБОЛЬСК(2)'},{chosen:'a',direction:'ТОБОЛЬСК(1)'},{chosen:'b',direction:'ТОБОЛЬСК(7)'}]),'ТОБОЛЬСК 1, 2');
  assert.equal(matchedDestination(o,[{chosen:'a',direction:'ТОБОЛЬСК'},{chosen:'a',direction:'ТОБОЛЬСК(1)'}]),'ТОБОЛЬСК / ТОБОЛЬСК 1');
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

const fgk='ФГК аг',innov='ФГК аг иннов';
const quota=(station,n)=>'ст. '+station+' не более — 195 универсальных; не более — '+n+' инновационных;';
test('FGK aliases unify ownership without confusing wagon type or other owners',()=>{
  assert.equal(ownerKey(fgk),ownerKey(innov));
  assert.equal(ownerKey(fgk),ownerKey('ФГК АК инновационные'));
  assert.equal(innovativeOwner(fgk),false);
  assert.equal(innovativeOwner('ФГК АК инновационные'),true);
  assert.notEqual(ownerKey('ФГК Иннов другой'),ownerKey(fgk));
  assert.notEqual(ownerKey('ПГК иннов'),ownerKey(fgk));
});
test('explicit station permission is an exception to the general universal-only rule',()=>{
  const os=[order('a',5,[fgk],'ТОБОЛЬСК'),order('b',2,[fgk],'СУРГУТ'),order('c',2,[fgk],'ДЕМЬЯНКА')];
  const ws=[wagon(1,innov,100),wagon(2,innov,80),wagon(3,fgk,20),wagon(4,fgk,10),wagon(5,'Другой',1000)];
  const notes=['Вагоны собственностью ФГК аг в погрузку берем только универсальные',quota('Тобольск',1),quota('Сугрут',0),'Демьянка не более — 63 универсальных;'];
  const r=plan(os,ws,['a'],{notes}).rows;
  assert.deepEqual(r.map(x=>x.innovation.limit),[1,0,0]);
  assert.deepEqual(r[0].wagons.map(w=>w.number),['00000001','00000003','00000004']);
  assert.equal(r[0].available,3);
  assert.equal(r[1].available,2);assert.equal(r[2].available,2);
});
test('only universal destination or order overrides positive allowance; missing rule is zero',()=>{
  const os=[order('a',3,[fgk],'Тобольск'),{...order('b',3,[fgk],'Пункт Б'),note:'Только универсальные'},order('c',3,[fgk],'Иное')],ws=[wagon(1,innov,100),wagon(2,fgk,10)];
  const r=plan(os,ws,[],{notes:[quota('Тобольск',4),'ст. Тобольск только универсальные',quota('Пункт Б',4)]}).rows;
  assert.deepEqual(r.map(x=>x.available),[1,1,1]);
  assert.deepEqual(r.map(x=>x.innovation.remaining),[0,0,0]);
});
test('directed innovative wagons are counted regardless of matches or removed orders',()=>{
  const os=[order('a',2,[fgk],'Тобольск'),order('b',2,[fgk],'Тобольск','20-40')],ws=[
    wagon(1,innov,100,'ТОБОЛЬСК(4)','Щ5/20'),wagon(2,innov,90,'ТОБОЛЬСК(9)','БХ'),wagon(3,innov,88,'ТОБОЛЬСК(1)','Щ20/40'),wagon(4,innov,70),wagon(5,innov,60),wagon(6,fgk,20)];
  const r=plan(os,ws,['a'],{notes:[quota('Тобольск',4)],completed:['b']}).rows[0];
  assert.equal(r.assigned,1);
  assert.deepEqual(r.innovation,{limit:4,occupied:3,remaining:1,onlyUniversal:false});
  assert.equal(r.proposed,1);assert.equal(r.wagons[0].owner,innov);
});
test('one common innovative limit for all selected orders, respects full order preference',()=>{
  const os=[order('a',2,[fgk],'Тобольск'),order('b',2,[fgk],'Тобольск')],ws=[wagon(1,innov,100),wagon(2,innov,90),wagon(3,innov,80),wagon(4,fgk,10)];
  const r=plan(os,ws,['a','b'],{notes:[quota('Тобольск',1)]}).rows;
  assert.equal(r.reduce((n,x)=>n+x.wagons.filter(w=>innovativeOwner(w.owner)).length,0),1);
  assert.equal(r.reduce((n,x)=>n+x.proposed,0),2);
  assert.equal(r.filter(x=>x.state==='possible').length,1);
});
test('shared limit is consumed between priorities; separate stations have independent limits',()=>{
  const os=[order('a',1,[fgk],'Тобольск','5-20',1),order('b',1,[fgk],'Тобольск','5-20',2),order('c',1,[fgk],'Пункт Б','5-20',2)];
  const ws=[wagon(1,innov,100),wagon(2,innov,90),wagon(3,innov,80),wagon(4,fgk,10)];
  const r=plan(os,ws,['a','b','c'],{notes:[quota('Тобольск',1),quota('Пункт Б',1)]}).rows;
  assert.deepEqual(r.map(x=>x.wagons[0]?.number),['00000001','00000004','00000002']);
});
test('different allowed owners still match precisely with shared innovative gates',()=>{
  const os=[order('a',2,[fgk,'Б'],'Тобольск'),order('b',2,[fgk],'Тобольск')],ws=[wagon(1,innov,100),wagon(2,innov,90),wagon(3,fgk,80),wagon(4,'Б',10),wagon(5,'Б',8)];
  const r=plan(os,ws,['a','b'],{notes:[quota('Тобольск',1)]}).rows;
  assert.deepEqual(r.map(x=>x.proposed),[2,2]);
  assert.ok(r[0].wagons.every(w=>w.owner==='Б'));assert.ok(r[1].wagons.every(w=>ownerKey(w.owner)===ownerKey(fgk)));
});
test('physical mixed FGK group matches by unified owner and consumes quota',()=>{
  const os=[order('a',2,[fgk],'Тобольск')],ws=[wagon(1,innov,100,'ТОБОЛЬСК(1)','Щ5/20'),wagon(2,fgk,10,'ТОБОЛЬСК(1)','Щ5/20'),wagon(3,innov,200)];
  const r=plan(os,ws,['a'],{notes:[quota('Тобольск',1)]});
  assert.equal(r.reviews.length,0);assert.equal(r.rows[0].assigned,2);assert.equal(r.rows[0].available,0);
});
test('quota above already equipped wagons is reported but more innovations never proposed',()=>{
  const os=[order('a',3,[fgk],'Тобольск')],ws=[wagon(1,innov,100,'ТОБОЛЬСК(1)','Щ5/20'),wagon(2,innov,200),wagon(3,fgk,10)];
  const r=plan(os,ws,['a'],{notes:[quota('Тобольск',0)]}).rows[0];
  assert.equal(r.assigned,1);assert.ok(r.notices.some(s=>s.includes('сверх разрешения')));assert.deepEqual(r.wagons.map(w=>w.owner),[fgk]);
});

test('TL RUS and TranLogRUS match across dispatch and PDF, preserving strict other ownership',()=>{
  assert.equal(ownerKey('ТЛ РУС'),ownerKey('ТранЛогРУС'));
  assert.equal(ownerKey('Т.Л. Рус'),ownerKey('ТранЛогРУС'));
  assert.notEqual(ownerKey('ТСК Логистика'),ownerKey('ТЛ РУС'));
  const o=order('a',2,['ТЛ РУС'],'Тобольск');
  const ws=[wagon(1,'ТранЛогРУС',30,'ТОБОЛЬСК(1)','Щ5/20'),wagon(2,'ТранЛогРУС',20),wagon(3,'ТСК Логистика',1000)];
  const r=plan([o],ws,['a']).rows[0];
  assert.equal(r.assigned,1);
  assert.equal(r.available,1);
  assert.equal(r.wagons[0].number,'00000002');
  assert.equal(r.possible_pct,100);
});
test('confirmed composite dispatch counts all 68 equipped wagons including alternate owner label',()=>{
  const {owners,complex}=ownerParts('49ваг. оборудовано + 19: 9 СНК ХОЛДИНГ (в подходе) + 6 ТЛ РУС + 4 Кузбтранцем (долгостои)');
  const o={...order('a',68,owners,'Тобольск','БХ'),complex};
  let n=0;
  const ws=[...Array.from({length:49},()=>wagon(++n,'СНК Холдинг',30,'ТОБОЛЬСК(1)','БХ')),...Array.from({length:13},()=>wagon(++n,'ТранЛогРУС',30,'ТОБОЛЬСК(1)','БХ')),...Array.from({length:6},()=>wagon(++n,'Кузбтранцем',30,'ТОБОЛЬСК(1)','БХ')),wagon(++n,'ТранЛогРУС',20)];
  const r=plan([o],ws,['a'],{reviewed:{a:owners}}).rows[0];
  assert.equal(r.assigned,68);
  assert.equal(r.proposed,0);
  assert.equal(r.possible_pct,100);
  assert.equal(r.state,'complete');
});
