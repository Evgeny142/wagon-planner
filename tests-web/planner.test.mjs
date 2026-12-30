import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,groupId,sameGroup,formatGroupDirection,matchedDestination} from '../docs/planner.mjs';
import {fractionKey,ownerParts,readOrders,ownerKey,innovativeOwner,ownerLimits} from '../docs/importers.mjs';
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
test('ambiguous group receives a provisional assignment and can be overridden',()=>{
  const os=[order('a',2,['А']),order('b',2,['А'])],ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',100)];
  const auto=plan(os,ws,['a','b']);
  assert.deepEqual(auto.rows.map(x=>x.assigned),[1,0]);
  assert.equal(auto.resolved[0].estimated,true);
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
test('different requests remain distinct, estimated assignments respect manual reservations',()=>{
  const os=[twin('a'),twin('b'),twin('c',2,'87654321')],ws=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,2),assignedWagon(4,2)];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,0);
  assert.deepEqual(r.rows.map(x=>x.assigned),[2,2,0]);
  assert.ok(r.resolved.every(g=>g.estimated&&g.options.length===2));
  const first=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'a'}});
  assert.deepEqual(first.rows.map(x=>x.assigned),[2,2,0]);
  assert.ok(first.resolved.find(g=>!g.manual).options.every(x=>!x.ids.includes('a')));
  const second=plan(os,ws,[],{mappings:{[groupId(ws[0])]:'c'}});
  assert.deepEqual(second.rows.map(x=>x.assigned),[2,0,2]);
  assert.equal(second.reviews.length,0);
});
test('same request but different order terms are not collapsed',()=>{
  const os=[twin('a',2,'12345678',{note:'Согласовать'}),twin('b',2,'12345678',{note:'Обычный'})],ws=[assignedWagon(1,1),assignedWagon(2,1)];
  const r=plan(os,ws,[]);
  assert.equal(r.reviews.length,0);
  assert.equal(r.resolved[0].options.length,2);
  assert.ok(r.resolved[0].estimated);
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
  assert.equal(replaced.matches[groupId(ws[2])],undefined);
  assert.match(replaced.reviews[0].reason,/изменился/);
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
  assert.deepEqual(plan(os,ws,[],{notes}).rows.map(x=>x.available),[3,2,2]);
  assert.deepEqual(r.map(x=>x.available),[3,0,0]);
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
  const o={...order('a',68,owners,'Тобольск','БХ'),complex,owners_raw:'49ваг. оборудовано + 19: 9 СНК ХОЛДИНГ (в подходе) + 6 ТЛ РУС + 4 Кузбтранцем (долгостои)'};
  let n=0;
  const ws=[...Array.from({length:49},()=>wagon(++n,'СНК Холдинг',30,'ТОБОЛЬСК(1)','БХ')),...Array.from({length:13},()=>wagon(++n,'ТранЛогРУС',30,'ТОБОЛЬСК(1)','БХ')),...Array.from({length:6},()=>wagon(++n,'Кузбтранцем',30,'ТОБОЛЬСК(1)','БХ')),wagon(++n,'ТранЛогРУС',20)];
  const r=plan([o],ws,['a'],{reviewed:{a:owners}}).rows[0];
  assert.equal(r.assigned,68);
  assert.equal(r.proposed,0);
  assert.equal(r.possible_pct,100);
  assert.equal(r.state,'complete');
});

const composite=(id,quantity,raw,dest='Пункт А',fraction='5-20')=>{
  const parsed=ownerLimits(raw,quantity),parts=ownerParts(raw);
  return {...order(id,quantity,parsed?.labels??parsed?.entries?.map(e=>e.label)??parts.owners,dest,fraction),complex:true,owners_raw:raw};
};
const confirmed=os=>Object.fromEntries(os.map(o=>[o.id,o.owners]));
const countByOwner=ws=>Object.fromEntries([...new Set(ws.map(w=>ownerKey(w.owner)))].map(k=>[k,ws.filter(w=>ownerKey(w.owner)===k).length]));
test('recognize actual additional-owner format and validate sums and aliases',()=>{
  const text='49ваг. оборудовано + 19: 9 СНК ХОЛДИНГ (в подходе) + 6 ТЛ РУС + 4 Кузбтранцем (долгостои)';
  assert.deepEqual(ownerLimits(text,68),{mode:'additional',prepared:49,entries:[{key:'снкхолдинг',label:'СНК ХОЛДИНГ',count:9},{key:'транлогрус',label:'ТЛ РУС',count:6},{key:'кузбтранцем',label:'Кузбтранцем',count:4}]});
  assert.equal(ownerLimits(text,69).mode,'unresolved');
  assert.equal(ownerLimits('49 оборудовано + 20: 9 СНК ХОЛДИНГ + 6 ТЛ РУС + 4 Кузбтранцем',68).mode,'unresolved');
  assert.equal(ownerLimits('2 А (1 в подходе) + 3 Б',5).mode,'unresolved');
  assert.equal(ownerLimits('3 ТЛ РУС + 2 ТранЛогРУС',5).entries[0].count,5);
  assert.equal(ownerLimits('2 ваг. А + 3ваг.Б',5).mode,'total');
  assert.equal(ownerLimits('А + Б',5),null);
});
test('55 of 68: six unavoidable additions consume the quota; oldest within each owner first',()=>{
  const o=composite('a',68,'49ваг. оборудовано + 19: 9 СНК ХОЛДИНГ + 6 ТЛ РУС + 4 Кузбтранцем','Тобольск','БХ');
  let n=0;const ws=[];
  // Original owners can be unspecified; here 40 of the already-dedicated group have another owner.
  for(let i=0;i<40;i++)ws.push(wagon(++n,'Изначальный',10,'ТОБОЛЬСК(1)','БХ'));
  for(let i=0;i<15;i++)ws.push(wagon(++n,'СНК Холдинг',10,'ТОБОЛЬСК(1)','БХ'));
  for(let i=0;i<15;i++)ws.push(wagon(++n,'СНК Холдинг',100-i));
  for(let i=0;i<10;i++)ws.push(wagon(++n,'ТранЛогРУС',80-i));
  for(let i=0;i<10;i++)ws.push(wagon(++n,'Кузбтранцем',60-i));
  const r=plan([o],ws,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.equal(r.assigned,55);assert.equal(r.proposed,13);assert.equal(r.possible_pct,100);
  assert.deepEqual(countByOwner(r.wagons),{'снкхолдинг':3,'транлогрус':6,'кузбтранцем':4});
  assert.equal(r.wagons.filter(w=>ownerKey(w.owner)==='снкхолдинг').at(-1).hours,98);
  assert.equal(r.available,13);
});
test('an abundance of one owner cannot exceed the additional cap or fill the whole deficit',()=>{
  const o=composite('a',68,'49 оборудовано + 19: 9 СНК Холдинг + 6 ТЛ РУС + 4 Кузбтранцем','Тобольск','БХ');
  const ws=[...Array.from({length:55},(_,i)=>wagon(i+1,'СНК Холдинг',20,'ТОБОЛЬСК(1)','БХ')),...Array.from({length:20},(_,i)=>wagon(i+56,'Кузбтранцем',90-i))];
  const r=plan([o],ws,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.deepEqual([r.assigned,r.available,r.proposed,r.deficit],[55,4,4,9]);
  assert.equal(r.state,'partial');
});
test('whole-order distribution is reduced by the actual owners and flags conflicts',()=>{
  const o=composite('a',5,'2 А + 3 Б');
  const ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',100),wagon(3,'А',90),wagon(4,'Б',20),wagon(5,'Б',10),wagon(6,'Б',8)];
  const r=plan([o],ws,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.deepEqual(countByOwner(r.wagons),{'а':1,'б':3});assert.equal(r.state,'possible');
  const conflict=plan([o],[wagon(7,'А',10,'Пункт А(1)','Щ5/20'),wagon(8,'А',10,'Пункт А(1)','Щ5/20'),...ws],['a'],{reviewed:confirmed([o])}).rows[0];
  assert.equal(conflict.state,'review');assert.equal(conflict.proposed,0);
});
test('unknown numeric format or changed confirmed owner set cannot bypass caps',()=>{
  const o=composite('a',5,'2 А + 2 Б');
  const ws=[wagon(1,'А',10),wagon(2,'Б',20)];
  const r=plan([o],ws,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.equal(r.state,'review');assert.equal(r.proposed,0);assert.equal(r.available,0);
  const x=composite('b',5,'2 А + 3 Б');
  const changed=plan([x],ws,['b'],{reviewed:{b:['А','Б','В']}}).rows[0];
  assert.equal(changed.state,'review');assert.equal(changed.proposed,0);
});
test('joint calculation can reassign wagons to complete both orders under owner caps',()=>{
  const a=composite('a',3,'1 оборудовано + 2: 1 А + 1 Б'),b=order('b',2,['А'],'Пункт Б');
  const os=[a,b],ws=[wagon(1,'А',10,'Пункт А(1)','Щ5/20'),wagon(2,'А',100),wagon(3,'А',80),wagon(4,'А',70),wagon(5,'Б',10)];
  const r=plan(os,ws,['a','b'],{reviewed:confirmed([a])}).rows;
  assert.deepEqual(r.map(x=>x.proposed),[2,2]);
  assert.deepEqual(countByOwner(r[0].wagons),{'а':1,'б':1});
  assert.equal(new Set(r.flatMap(x=>x.wagons.map(w=>w.number))).size,4);
});
test('joint flow obeys both canonical-FGK owner caps and one destination innovation cap',()=>{
  const a=composite('a',3,'1 ФГК аг + 2 Б','Тобольск'),b=composite('b',2,'1 ФГК аг иннов + 1 В','Тобольск');
  const ws=[wagon(1,innov,100),wagon(2,innov,90),wagon(3,innov,80),wagon(4,fgk,70),wagon(5,'Б',10),wagon(6,'Б',8),wagon(7,'В',7)];
  const r=plan([a,b],ws,['a','b'],{reviewed:confirmed([a,b]),notes:[quota('Тобольск',1)]}).rows;
  assert.deepEqual(r.map(x=>x.proposed),[3,2]);
  assert.equal(countByOwner(r[0].wagons)[ownerKey(fgk)],1);
  assert.equal(countByOwner(r[1].wagons)[ownerKey(fgk)],1);
  assert.equal(r.flatMap(x=>x.wagons).filter(w=>innovativeOwner(w.owner)).length,1);
});
test('fully collected composite has zero available and makes no extra picks',()=>{
  const o=composite('a',4,'2 оборудовано + 2: 1 А + 1 Б');
  const ws=[wagon(1,'Изначальный',10,'Пункт А(1)','Щ5/20'),wagon(2,'Изначальный',10,'Пункт А(1)','Щ5/20'),wagon(3,'А',10,'Пункт А(1)','Щ5/20'),wagon(4,'Б',10,'Пункт А(1)','Щ5/20'),wagon(5,'А',100)];
  const r=plan([o],ws,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.deepEqual([r.assigned,r.available,r.proposed,r.possible_pct,r.state],[4,0,0,100,'complete']);
  assert.equal(r.matching.length,0);
});

test('absent names create no notices and similar names cannot substitute for them',()=>{
  const os=[order('a',1,['Оператор А','Оператор Б','оператор Б.','Оператор В'])];
  const r=plan(os,[wagon(1,'Оператор А',10),wagon(2,'Оператор ББ',100)],['a']).rows[0];
  assert.deepEqual(r.notices,[]);
  assert.deepEqual(r.issues,[]);
  assert.equal(r.state,'possible');
  assert.deepEqual(r.wagons.map(w=>w.number),['00000001']);
});
test('matching owners cannot override availability restrictions',()=>{
  const os=[order('a',2,['А','Б','В','Г'])];
  const ws=[wagon(1,'А',10,'Пункт Б','Щ5/20'),wagon(2,'Б',15,'','ПОРОЖ','Брак'),
    wagon(3,'В',50,'','ОТСТОЙ'),wagon(4,'Г',20,'','ПОРОЖ','Исправный','ТИМ')];
  const r=plan(os,ws,['a']).rows[0];
  assert.equal(r.available,0);
});
test('canonical aliases respect selection and quota logic',()=>{
  const os=[order('a',3,['ТЛ РУС','ФГК аг','Владелец Ё'])];
  const r=plan(os,[wagon(1,'ТранЛогРУС',10),wagon(2,'ФГК аг иннов',20),wagon(3,'владелец е.',30)],['a']).rows[0];
  assert.equal(r.proposed,2);
});
test('PDF refresh updates available stock and excludes removed rows',()=>{
  const os=[order('a',2,['А']),order('b',2,['Б'])];
  const old=plan(os,[wagon(1,'Б',5)],[],{completed:['b']});
  assert.deepEqual(old.rows.map(r=>[r.id,r.available,r.notices]),[['a',0,[]]]);
  const next=plan(os,[wagon(2,'А',3)],[],{previous:old,completed:['b']});
  assert.deepEqual(next.rows.map(r=>[r.id,r.available,r.notices]),[['a',1,[]]]);
  assert.deepEqual(plan(os,[],[]).rows.map(r=>r.notices),[[],[]]);
});
test('complex owner lists still require independent confirmation',()=>{
  const os=[{...order('a',1,['А','Б']),complex:true}],ws=[wagon(1,'А',15)];
  const first=plan(os,ws,['a']).rows[0];
  assert.equal(first.state,'review');
  const reviewed=plan(os,ws,['a'],{reviewed:{a:['А']}}).rows[0];
  assert.equal(reviewed.proposed,1);
});

const timed=(id,n,note,owner='А')=>({...order(id,n,[owner]),note});
const schedule=(orders,stamp,selected=orders.map(o=>o.id),ws=[wagon(1,'А',30)])=>
  makePlan({orders,dates:['18.12.2026']},{wagons:ws,stamp},selected).rows;

const queues=()=>[timed('a',9,'I ОЧЕРЕДЬ'),timed('b',11,'II ОЧЕРЕДЬ'),timed('c',36,'III ОЧЕРЕДЬ')];
const fleet=n=>Array.from({length:n},(_,i)=>wagon(i+1,'А',i+1));

test('two selected queues can fill at once, even in reverse click and row order',()=>{
  const [a,b,c]=queues(),ws=fleet(20);
  const rows=plan([c,b,a],ws,['b','a']).rows.reverse();
  assert.deepEqual(rows.map(x=>x.proposed),[9,11,0]);
  assert.deepEqual(rows.map(x=>x.available),[9,11,0]);
  assert.deepEqual(rows.map(x=>x.state),['possible','possible','short']);
  assert.deepEqual(rows.map(x=>x.assigned),[0,0,0]);
  assert.equal(rows[0].wagons.at(-1).hours,12);
  assert.equal(rows[1].wagons[0].hours,11);
  assert.equal(new Set(rows.flatMap(r=>r.matching.map(w=>w.number))).size,20);
});
test('selection reduces shared availability, percentages and deficit, clearing restores the pool',()=>{
  const os=queues(),ws=fleet(15);
  const run=ids=>plan(os,ws,ids).rows;
  assert.deepEqual(run([]).map(x=>x.available),[15,15,15]);
  const first=run(['a']);
  assert.deepEqual(first.map(x=>x.available),[15,6,6]);
  assert.deepEqual([first[1].possible_pct,first[1].deficit,first[1].state],[54.5,5,'partial']);
  const both=run(['b','a']);
  assert.deepEqual(both.map(x=>x.proposed),[9,6,0]);
  assert.deepEqual(both.map(x=>x.available),[9,6,0]);
  assert.deepEqual(both[1].matching.map(w=>w.hours),[6,5,4,3,2,1]);
  assert.deepEqual(run(['b']).map(x=>x.available),[4,15,4]);
  assert.deepEqual(run([]).map(x=>x.available),[15,15,15]);
});
test('a later queue can be selected on its own and unselected orders do not reserve wagons',()=>{
  const os=queues(),ws=fleet(15);
  const only=plan(os,ws,['c']).rows;
  assert.deepEqual(only.map(r=>r.wagons.length),[0,0,15]);
  assert.deepEqual(only.map(r=>r.available),[0,0,15]);
  assert.deepEqual(plan(os,ws,['c','a']).rows.map(r=>r.proposed),[9,0,6]);
  assert.deepEqual(plan(os,fleet(25),['c','a','b']).rows.map(r=>r.proposed),[9,11,5]);
});
test('only missing numbers count and archiving immediately releases the reservation',()=>{
  const a={...timed('a',2,'1-я очередь'),destination:'Пункт Б'},b=timed('b',1,'Очередь № 2');
  const ws=[wagon(1,'А',100,'Пункт Б','Щ5/20'),wagon(2,'А',90),wagon(3,'А',70)];
  const r=plan([a,b],ws,['a','b']).rows;
  assert.equal(r[0].assigned,1);assert.deepEqual(r.map(x=>x.proposed),[1,1]);
  assert.equal(r[1].wagons[0].hours,70);
  assert.equal(plan([a,b],ws,['b'],{completed:['a']}).rows[0].available,2);
  const updated=plan([a,b],[...ws,wagon(4,'А',80,'Пункт Б','Щ5/20')],['a','b']).rows;
  assert.equal(updated[0].state,'complete');assert.equal(updated[1].available,2);
});
test('automatic directed groups credit the first queue, leaving free stock for the second',()=>{
  const os=[timed('a',1,'I очередь'),timed('b',1,'II очередь'),timed('c',1,'III очередь')];
  const ws=[wagon(1,'А',60,'Пункт А(1)','Щ5/20'),wagon(2,'А',90)];
  assert.equal(plan(os,ws,['b']).rows[1].proposed,1);
  const r=plan(os,ws,['a','b','c'],{mappings:{[groupId(ws[0])]:'a'}}).rows;
  assert.deepEqual(r.map(x=>x.state),['complete','possible','short']);
});
test('only overlapping wagon numbers are deducted, including aliases and non-queue orders',()=>{
  const os=[timed('a',1,'I очередь','ТЛ РУС'),timed('b',1,'II очередь','ТранЛогРУС'),timed('c',1,'II очередь','Б'),order('d',3,['Б','ТЛ РУС']),{...timed('e',1,'II очередь','ТЛ РУС'),kind:'КР'}];
  const ws=[wagon(1,'ТЛ РУС',80),wagon(2,'Б',100),{...wagon(3,'ТЛ РУС',20),kind:'КР'}];
  assert.deepEqual(plan(os,ws,['a']).rows.map(r=>r.available),[1,0,1,1,1]);
  assert.deepEqual(plan(os,ws,['d']).rows.map(r=>r.available),[0,0,0,2,1]);
});
test('strict date inside a later queue does not bypass earlier selected queues',()=>{
  const os=[timed('a',1,'I очередь'),timed('b',1,'II очередь, строго 19/12')];
  const r=schedule(os,'19.12.2026',['b']);
  assert.equal(r[1].dateStatus,'last');assert.equal(r[1].proposed,1);
  assert.deepEqual(schedule(os,'19.12.2026',['b','a']).map(x=>x.proposed),[1,0]);
});
test('station allowance spent on a selected row reduces even non-selected previews',()=>{
  const os=[order('a',1,[fgk],'Тобольск'),order('b',4,[fgk],'Тобольск'),order('c',3,[fgk],'Сургут')];
  const ws=[wagon(1,innov,90),wagon(2,innov,80),wagon(3,fgk,70)];
  const notes=[quota('Тобольск',1),quota('Сургут',1)];
  const r=plan(os,ws,['a'],{notes}).rows;
  assert.deepEqual(r.map(x=>x.available),[2,1,2]);
  assert.deepEqual(r.map(x=>x.innovation.remaining),[1,0,1]);
  assert.equal(r[1].possible_pct,25);
  assert.deepEqual(plan(os,ws,[],{notes}).rows.map(x=>x.available),[2,2,2]);
});
test('review does not reserve anything, and refreshed stock replaces old picks',()=>{
  const os=queues();
  const held=plan(os,fleet(10),['a'],{holds:['a']});
  assert.equal(held.rows[1].available,10);
  const before=plan(os,fleet(10),['a']);
  const after=plan(os,fleet(13),['a'],{previous:before});
  assert.equal(before.rows[1].available,1);assert.equal(after.rows[1].available,4);
  assert.deepEqual(after.rows[0].wagons.map(w=>w.hours),[13,12,11,10,9,8,7,6,5]);
});
test('inclusive strict dates use the PDF stamp, only a warning outside the range',()=>{
  const os=[timed('a',1,'СТРОГО 18-19.12'),timed('b',1,'I очередь')];
  const run=d=>schedule(os,'Простой вагонов на '+d+' декабря 06 час 49 мин');
  assert.equal(run(17)[0].dateStatus,'early');
  assert.equal(run(18)[0].dateStatus,'active');
  assert.equal(run(19)[0].dateStatus,'last');
  assert.deepEqual(run(19).map(r=>r.proposed),[1,0]);
  assert.equal(run(20)[0].dateStatus,'late');
  for(const day of [17,20]){
    assert.deepEqual(run(day).map(r=>r.proposed),[0,1]);
    const r=schedule(os,day+'.12.2026',['a'])[0];
    assert.equal(r.proposed,1);assert.equal(r.notices.length,1);assert.deepEqual(r.issues,[]);
  }
});
test('single dates and end-of-year intervals, including full explicit years',()=>{
  const a=timed('a',1,'строго 31.12 – 02.01.2027');
  assert.equal(schedule([a],'на 1 января 06 час')[0].dateStatus,'active');
  assert.equal(schedule([a],'на 2 января 06 час')[0].dateStatus,'last');
  assert.equal(schedule([a],'на 3 января 06 час')[0].dateStatus,'late');
  assert.equal(schedule([timed('a',1,'строго 19/12')],'19.12.2026')[0].dateStatus,'last');
});
test('unreadable strict dates warn only, ordinary loading dates do not impose a deadline',()=>{
  for(const note of ['строго 31.02','строго 21-19.12','строго по согласованию','строго 18.12 или 20.12']){
    const r=schedule([timed('a',1,note)],'19.12.2026')[0];
    assert.equal(r.dateStatus,'unknown');assert.equal(r.proposed,1);assert.equal(r.notices.length,1);
  }
  assert.equal(schedule([timed('a',1,'строго 18.12')],'')[0].proposed,1);
  const ordinary={...timed('b',1,''),load_date:'на 18-19/12'};
  assert.equal(schedule([ordinary],'20.12.2026')[0].dateStatus,'');
  assert.equal(schedule([{...ordinary,note:'СТРОГО'}],'20.12.2026')[0].dateStatus,'late');
});
test('a late date does not erase the assembled group',()=>{
  const r=schedule([timed('a',1,'СТРОГО 18.12')],'20.12.2026',['a'],[wagon(1,'А',100,'Пункт А','Щ5/20')])[0];
  assert.equal(r.state,'complete');assert.equal(r.assigned,1);assert.deepEqual(r.notices,[]);
});

test('confirmed dispatch aliases keep distinct owners separate',()=>{
  assert.equal(ownerKey('МОДУМ'),ownerKey('Модум-Транс'));
  assert.equal(ownerKey('СНК-Холдинг'),ownerKey('СНК Холдинг'));
  assert.equal(ownerKey('СНК‑Холдинг'),ownerKey('СНК Холдинг'));
  const names=['КТЦ','Кузбтранцем','НОВА-ТРЭЙД','НОВОТРАНС','ППЖТ','ТСК Логистика','РефТранс',
    'СОБ','СОБ КЛ','СОБ КЛ (СНК)','СНК Холдинг','Модум-Транс'];
  assert.equal(new Set(names.map(ownerKey)).size,names.length);
  const r=plan([order('a',2,['СНК-Холдинг','МОДУМ'])],[wagon(1,'СНК Холдинг',90),wagon(2,'Модум-Транс',110)],['a']).rows[0];
  assert.deepEqual(r.wagons.map(w=>w.owner),['Модум-Транс','СНК Холдинг']);
});
test('a double-use wagon must actually change owner in the PDF, even if already empty',()=>{
  const os=[order('a',1,['СНК-Холдинг'])];
  const pending=wagon(1,'СОБ КЛ (СНК)',200);
  const first=plan(os,[pending],['a']);
  assert.equal(first.rows[0].available,0);
  assert.equal(plan(os,[pending],['a'],{reviewed:{a:[pending.owner]}}).rows[0].proposed,0);
  assert.equal(plan(os,[{...pending,cargo:'ОТСТОЙ'}],['a'],{outstay:true}).rows[0].proposed,0);
  const next=plan(os,[{...pending,owner:'СНК Холдинг'}],['a'],{previous:first});
  assert.equal(next.rows[0].wagons[0].number,pending.number);
});
test('surplus is actual stock, never a proposal or a negative deficit',()=>{
  const orders=[order('a',2,['МОДУМ','Б']),order('b',1,['МОДУМ'],'Пункт Б')];
  const group=['Б','Б','Модум-Транс'].map((owner,i)=>wagon(i+1,owner,20,'Пункт А','Щ5/20'));
  const free=wagon(4,'Модум-Транс',44);
  const p=plan(orders,[...group,free],['a','b']);
  const [a,b]=p.rows;
  assert.equal(p.reviews.length,0);
  assert.deepEqual([a.assigned,a.surplus,a.current_pct,a.possible_pct,a.state,a.deficit,a.proposed,a.available],
                   [3,1,100,100,'complete',0,0,0]);
  assert.deepEqual(a.notices,['Сверх плана +1']);
  assert.equal(b.wagons[0].number,free.number);
  const refreshed=plan(orders,group.slice(0,2),[],{previous:p});
  assert.equal(refreshed.rows[0].surplus,0);
  assert.equal(refreshed.rows[0].notices.length,0);
});
test('avoid overflowing a smaller row when a full-sized match exists',()=>{
  const group=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,1)];
  const p=plan([twin('a',2),twin('b',3)],group,[]);
  assert.deepEqual(p.rows.map(r=>r.assigned),[0,3]);
  const ambiguous=plan([twin('a',1),twin('b',2)],group,[]);
  assert.equal(ambiguous.reviews.length,1);
  assert.deepEqual(ambiguous.rows.map(r=>r.assigned),[0,0]);
  const resolved=plan([twin('a',1),twin('b',2)],group,[],{mappings:{[groupId(group[0])]:'b'}});
  assert.equal(resolved.rows[1].surplus,1);
});
test('over-plan stock does not override an owner shortfall',()=>{
  const o=composite('a',2,'1 А + 1 Б');
  const group=[assignedWagon(1,1),assignedWagon(2,1),assignedWagon(3,1)];
  const r=plan([o],group,['a'],{reviewed:confirmed([o])}).rows[0];
  assert.equal(r.state,'review');
  assert.equal(r.proposed,0);
  group[0].owner='Б';
  assert.equal(plan([o],group,['a'],{reviewed:confirmed([o])}).rows[0].state,'complete');
});

test('unselected forecasts show available paths without changing any joint picks',()=>{
  const os=[order('a',1,['А']),order('b',2,['А']),order('c',1,['А'])];
  const ws=[wagon(1,'А',30),wagon(2,'А',120),wagon(3,'А',60)];
  ws[2].path='12';
  const [a,b,c]=plan(os,ws,['a']).rows;
  assert.deepEqual(a.forecast,[]);
  assert.deepEqual(a.wagons.map(w=>w.number),[ws[1].number]);
  assert.deepEqual(b.wagons,[]);
  assert.deepEqual(b.forecast,[ws[2].number,ws[0].number]);
  assert.deepEqual(b.matching.map(w=>w.path),['12','1']);
  assert.deepEqual(c.forecast,[ws[2].number]);
  assert.equal(c.available,2);
  assert.deepEqual(plan(os,ws,[]).rows[2].forecast,[ws[1].number]);
});
test('a forecast respects quotas and does not suggest wagons before review',()=>{
  const o=composite('a',3,'1 А + 2 Б');
  const ws=[wagon(1,'А',100),wagon(2,'А',80),wagon(3,'Б',30)];
  assert.deepEqual(plan([o],ws,[]).rows[0].forecast,[]);
  const r=plan([o],ws,[],{reviewed:confirmed([o])}).rows[0];
  assert.deepEqual(r.forecast,[ws[0].number,ws[2].number]);
  assert.equal(r.matching.length,r.available);
  assert.equal(r.proposed,2);
  assert.deepEqual(r.wagons,[]);
});

function pdfGroups(...sizes){
  let n=0;
  return sizes.flatMap((size,i)=>Array.from({length:size},()=>assignedWagon(++n,i)));
}
test('four tens and nine are reconciled together even if the partial group appears first',()=>{
  const os=[twin('x',13),...['a','b','c','d'].map(id=>twin(id,10))];
  const ws=pdfGroups(9,10,10,10,10);
  const p=plan(os,ws,[]);
  assert.equal(p.reviews.length,0);
  assert.deepEqual(p.rows.map(r=>r.assigned),[9,10,10,10,10]);
  assert.deepEqual(p.rows.map(r=>r.deficit),[4,0,0,0,0]);
  assert.equal(p.rows[0].current_pct,69.2);
  assert.deepEqual(plan(os,ws.reverse(),['a','x']).matches,p.matches);
  assert.equal(new Set(Object.values(p.matches)).size,5);
});
test('a flexible group leaves the only compatible row for its neighbour',()=>{
  const os=[order('either',2,['А','Б']),order('only',2,['А'])];
  const ws=pdfGroups(2,2);
  for(const w of ws.slice(2))w.owner='Б';
  const p=plan(os,ws,[]);
  assert.equal(p.matches[groupId(ws[0])],'only');
  assert.equal(p.matches[groupId(ws[2])],'either');
  assert.deepEqual(p.rows.map(r=>r.assigned),[2,2]);
});
test('matching uses exact size before queue, then strict window and dispatch position',()=>{
  const ws=pdfGroups(2);
  const os=[timed('third',2,'III очередь'),timed('next',2,'II очередь строго 31.12'),
    timed('first',3,'I очередь'),timed('near',2,'II очередь строго 30.12')];
  const choose=orders=>makePlan({orders,dates:['26.12.2026']},{wagons:ws,stamp:'26.12.2026'}).matches[groupId(ws[0])];
  assert.equal(choose(os),'near');
  assert.equal(choose([os[0],os[2]]),'third');
  assert.equal(choose([timed('z',2,''),timed('a',2,'')]),'z');
  assert.equal(choose([timed('z',2,'II очередь строго 26.12'),timed('a',2,'I очередь')]),'a');
});
test('two full rows remain editable and a correction displaces the automatic assignment',()=>{
  const os=[twin('a',2),twin('b',3)],ws=pdfGroups(2,2);
  const p=plan(os,ws,[]),id=groupId(ws[0]);
  assert.ok(p.resolved.find(g=>g.id===id).options.some(x=>x.id==='b'&&x.redistribute));
  const q=plan(os,ws,[],{previous:p,mappings:{[id]:'b'}});
  assert.equal(q.matches[id],'b');
  assert.equal(q.matches[groupId(ws[2])],'a');
  assert.equal(q.resolved.find(g=>g.id===id).manual,true);
  assert.equal(q.reviews.length,0);
});
test('numbers follow a renamed group with the same route even if index labels swap',()=>{
  const os=[twin('a',2),twin('b',2)],ws=pdfGroups(2,2);
  const old=plan(os,ws,[]);
  const swapped=ws.map((w,i)=>({...w,direction:i<2?ws[2].direction:ws[0].direction}));
  const next=plan(os,swapped,[],{previous:old});
  for(let i=0;i<ws.length;i++)assert.equal(next.matches[groupId(swapped[i])],old.matches[groupId(ws[i])]);
  assert.equal(next.reviews.length,0);
});
test('full additional quotas reconcile without prompting, deficient mix still needs review',()=>{
  const o=composite('a',5,'2 оборудовано + 3: 2 А + 1 Б');
  const ws=pdfGroups(5);
  ws[0].owner='Б';
  const p=plan([o],ws,['a']);
  assert.equal(p.reviews.length,0);
  assert.equal(p.rows[0].state,'complete');
  assert.equal(p.rows[0].assigned,5);
  ws[0].owner='А';
  const mismatch=plan([o],ws,['a']);
  assert.equal(mismatch.rows[0].state,'review');
  assert.equal(mismatch.rows[0].proposed,0);
});
test('local FGK restrictions send an innovative group to its permitted row',()=>{
  const os=[timed('u',1,'только универсальные','ФГК аг'),timed('f',1,'','ФГК аг')];
  const ws=pdfGroups(1,1);
  ws[0].owner='ФГК аг иннов';ws[1].owner='ФГК аг';
  const p=plan(os,ws,[],{notes:['Пункт А не более 1 инновационных']});
  assert.equal(p.matches[groupId(ws[0])],'f');
  assert.equal(p.matches[groupId(ws[1])],'u');
});

test('mixed quantities reserve missing fixed stock even when unrestricted stock is plentiful',()=>{
  const o=composite('a',10,'3 А + 2 Б + В');
  const ws=['А','А','Б','Б','Б','В','В','В','В','В','В','В'].map((k,i)=>wagon(i+1,k,i+1));
  const forecast=plan([o],ws,[]).rows[0],r=plan([o],ws,['a']).rows[0];
  assert.deepEqual([r.available,r.proposed,r.deficit,r.possible_pct],[9,9,1,90]);
  assert.deepEqual(countByOwner(r.wagons),{'а':2,'б':2,'в':5});
  assert.deepEqual(forecast.forecast,r.wagons.map(w=>w.number));
  assert.deepEqual(r.ownerCaps.map(x=>[x.picked,x.limit]),[[2,3],[2,2],[5,5]]);
  assert.equal(plan([o],ws.concat(wagon(15,'А',1)),['a']).rows[0].state,'possible');
});
test('several unnumbered owners share the remainder in dwell order, including after PDF refresh',()=>{
  const o=composite('a',5,'Б + 2 А + В');
  const free=[wagon(1,'В',12),wagon(2,'Б',8),wagon(3,'Б',20),wagon(4,'В',11),wagon(5,'А',4)];
  const p=plan([o],free,['a']);
  assert.deepEqual(p.rows[0].wagons.map(w=>w.hours),[20,12,11,4]);
  const assigned=[wagon(6,'Б',20,'Пункт А','Щ5/20'),wagon(7,'А',3,'Пункт А','Щ5/20')];
  const r=plan([o],assigned.concat(free),['a'],{previous:p}).rows[0];
  assert.equal(r.assigned,2);
  assert.deepEqual(r.wagons.map(w=>w.hours),[20,12,4]);
  assert.deepEqual(r.ownerCaps.map(x=>x.limit),[1,2]);
  assert.equal(plan([o],free.filter(w=>w.owner!=='Б').concat(wagon(8,'В',5)),['a']).rows[0].proposed,4);
});
test('shared remainder holds across joint picks and station limits',()=>{
  const a=composite('a',4,'2 А + Б + ФГК аг','Тобольск'),b=order('b',1,['Б'],'Пункт Б');
  const ws=[wagon(1,'А',2),wagon(2,'Б',60),wagon(3,'Б',50),wagon(4,innov,90),wagon(5,innov,80),wagon(6,fgk,70)];
  const rows=plan([a,b],ws,['a','b'],{notes:[quota('Тобольск',1)]}).rows;
  assert.deepEqual(rows.map(r=>r.proposed),[3,1]);
  assert.deepEqual(rows[0].wagons.map(w=>w.hours),[90,70,2]);
  assert.equal(new Set(rows.flatMap(r=>r.wagons.map(w=>w.number))).size,4);
});
test('mixed additional quotas account only for real additions across reports',()=>{
  const a=composite('a',5,'2 оборудовано + 3: 1 А + Б + В');
  const assigned=[wagon(1,'Д',3,'Пункт А','Щ5/20'),wagon(2,'Д',3,'Пункт А','Щ5/20')];
  const free=[wagon(3,'Б',2),wagon(4,'В',4),wagon(5,'В',9)];
  const reviewed=confirmed([a]);
  // None of the initial owners match the additional list. Identify this group first.
  assert.equal(plan([a],assigned.concat(free),['a'],{reviewed}).rows[0].state,'review');
  const mappings={[groupId(assigned[0])]:'a'};
  const p=plan([a],assigned.concat(free),['a'],{reviewed,mappings});
  assert.equal(p.rows[0].proposed,2);
  const next=plan([a],assigned.concat(wagon(6,'Б',4,'Пункт А','Щ5/20'),free),['a'],{reviewed,previous:p});
  assert.deepEqual(next.progress.a.used,[0,1]);
  assert.deepEqual(next.rows[0].wagons.map(w=>w.hours),[9]);
  assert.equal(next.rows[0].deficit,1);
});
test('reject contradictory aliases, impossible sums and ambiguous instructions, preserve zero',()=>{
  for(const raw of ['2 МОДУМ + Модум-Транс','Б + 2 Б','4 А + Б','2 А + 1','2 А + до 1 Б','2 А + по согласованию','2 А + '])
    assert.equal(ownerLimits(raw,3).mode,'unresolved',raw);
  const o=composite('a',2,'0 А + Б + В');
  assert.deepEqual(plan([o],[wagon(1,'А',100),wagon(2,'Б',2),wagon(3,'В',4)],['a']).rows[0].wagons.map(w=>w.hours),[4,2]);
});
