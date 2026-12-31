import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readOrders,readWagons,outstayAllowed} from '../docs/importers.mjs';
import {makePlan,groupId} from '../docs/planner.mjs';
import sax from '../docs/vendor/sax.js';

function sample(ext,request='12345678'){
  const file=fileURLToPath(new URL('./fixtures.py',import.meta.url));
  return new Uint8Array(execFileSync(process.env.PYTHON||'python3',[file,ext,request]));
}
for(const ext of ['ods','xlsx']){
  test(ext+' retains blank request numbers, independent selection and matching',async()=>{
    const dispatch=await readOrders(sample(ext,ext==='ods'?'':'   '),'demo.'+ext,sax);
    const [a,b,c]=dispatch.orders;
    assert.equal(dispatch.orders.length,3);
    assert.deepEqual(dispatch.orders.map(o=>o.request),['','','87654321']);
    assert.deepEqual([a.position,b.position],[{index:1,total:2},{index:2,total:2}]);
    assert.notEqual(a.id,b.id);
    assert.equal(c.position,undefined);
    const free=Array.from({length:3},(_,i)=>({number:String(10101010+i),kind:'ПВ',owner:'А',
      direction:'',cargo:'ПОРОЖ',state:'Исправный',path:'5',hours:42-i}));
    const both=makePlan(dispatch,{wagons:free},[a.id,b.id]);
    assert.equal(new Set(both.rows.flatMap(r=>r.wagons.map(w=>w.number))).size,3);
    const done=makePlan(dispatch,{wagons:free},[a.id,b.id],{},{},[],[a.id]);
    assert.deepEqual(done.rows.map(r=>r.id),[b.id,c.id]);
    assert.equal(done.rows[0].proposed,2);
    const loaded={...free[0],number:'10101020',direction:'Пункт А(7)',cargo:'Щ5-20'};
    const report={wagons:[loaded,...free]};
    const pending=makePlan(dispatch,report,[a.id,b.id]);
    assert.equal(pending.reviews.length,0);
    assert.equal(pending.resolved[0].estimated,true);
    assert.equal(pending.resolved[0].chosen,a.id);
    assert.deepEqual(pending.resolved[0].options.map(x=>x.id).sort(),[a.id,b.id].sort());
    const plan=makePlan(dispatch,report,[a.id,b.id],{[groupId(loaded)]:b.id});
    assert.deepEqual(plan.rows.map(r=>r.assigned),[0,1,0]);
    assert.deepEqual(plan.rows.map(r=>r.proposed),[2,1,0]);
    assert.deepEqual(b.position,{index:2,total:2});
  });
  test('read compressed '+ext+' and reject a malformed request',async()=>{
    const result=await readOrders(sample(ext),'demo.'+ext,sax);
    assert.deepEqual(result.orders[0].owners,['А','Б']);
    assert.equal(result.orders[0].timing.queue,2);
    assert.equal(result.orders[0].quantity,2);
    await assert.rejects(readOrders(sample(ext,'12-34'),'demo.'+ext,sax),/номер заявки/);
  });
}
test('real PDF.js extraction of synthetic Cyrillic PDF, split number and total',async()=>{
  // Rendering is disabled. The PDF.js browser bundle checks these DOM types on load.
  globalThis.DOMMatrix??=class {};
  globalThis.Path2D??=class {};
  globalThis.ImageData??=class {};
  const pdf=await import('../docs/vendor/pdf.mjs');
  const result=await readWagons(sample('pdf'),pdf);
  assert.equal(result.wagons[0].number,'12345678');
  assert.equal(result.wagons[0].path,'45');
  assert.equal(result.wagons[0].hours,45);
  assert.equal(result.audit.joined,1);
  assert.equal(result.audit.total,1);
});
function page(clock,numbers,total,extraRows=[]){
  const line=(values,y)=>values.map((str,i)=>({str,transform:[1,0,0,1,100*(i+1),y],width:10}));
  const header=['Владелец','№','Вид','Разме','испр','Дата','Время','Простой,','Пере-й,','Вид груза','Направление','Станция','Путь','Клиент','№','№'];
  const row=n=>['А',n,'ПВ','20','Исправный','19.12.2026','02:35','45','','ПОРОЖ','','Станция','путь 45'];
  const items=[
    ...(clock?line(['Простой вагонов на '+clock],750):[]),
    ...line(header,700),...numbers.flatMap((n,i)=>line(row(n),600-30*i)),
    ...extraRows.flatMap((cells,i)=>line(cells,350-20*i)),
    ...(total?line(['Итого вагонов '+total],200):[])
  ];
  return {getTextContent:async()=>({items}),cleanup(){}};
}
const read=(...pages)=>readWagons([1],{getDocument:()=>({promise:Promise.resolve({
  numPages:pages.length,getPage:async i=>pages[i-1],destroy(){}
})})});
const clock='19 декабря 06 час 49 мин';
const first=page(clock,['12345678']);
test('one timestamp for multiple pages, audit duplicates and page counts',async()=>{
  const result=await read(first,page('', ['12345678','87654321'],2));
  assert.equal(result.audit.duplicates,1);
  assert.deepEqual(result.audit.counts,[1,2]);
  assert.equal(result.wagons.length,2);
});
const subtotal=['Итог по влад.','','','','','','','123','96'];
test('a final page may contain only an owner subtotal or a verified grand total',async()=>{
  for(const last of [page('',[],null,[subtotal]),page('',[],1),page(clock,[],1,[subtotal])]){
    const result=await read(first,last);
    assert.deepEqual(result.audit.counts,[1,0]);
    assert.deepEqual(result.wagons.map(w=>w.number),['12345678']);
  }
  await assert.rejects(read(first,page('',[],2,[subtotal])),/распознано 1/);
});
test('a subtotal cannot mask empty pages, unrecognized text or damaged records',async()=>{
  const last=page('',[],null,[subtotal]);
  await assert.rejects(read(page(clock,[],null,[subtotal])),/ни одного вагона/);
  await assert.rejects(read(first,last,first),/Страница 2/);
  for(const extra of [[],[['Итог по влад.']],[subtotal,['неразборчиво']],[['Страница 2']]])
    await assert.rejects(read(first,page('',[],null,extra)),/ни одного вагона/);
  await assert.rejects(read(first,page('', ['1234X678'],null,[subtotal])),/Номер вагона/);
});
test('reject mixed days, mixed times and missing first timestamp',async()=>{
  for(const stamp of ['20 декабря 06 час 49 мин','19 декабря 06 час 50 мин'])
    await assert.rejects(read(first,page(stamp,['12345678'])),/разные даты или время/);
  await assert.rejects(read(page('',['12345678'])),/нет даты/);
});
test('never drop a malformed wagon row or ignore a mismatched report total',async()=>{
  for(const n of ['','1234567','1234X678'])await assert.rejects(read(page(clock,['12345678',n])),/Номер вагона/);
  await assert.rejects(read(page(clock,['12345678'],2)),/распознано 1/);
});
test('outstay requires explicit unconditional dispatch permission',()=>{
  const yes='Вагоны прибывшие в отстой берем в погрузку !!!';
  assert.equal(outstayAllowed([yes]),true);
  assert.equal(outstayAllowed(['Вагоны из отстоя можно брать под погрузку.']),true);
  assert.equal(outstayAllowed(['Вагоны в отстое тоже можно брать в погрузку']),true);
  for(const rules of [[],['Вагоны в отстое'],['Отстой не берём в погрузку'],[yes,'Из отстоя брать запрещено'],
    ['Вагоны из отстоя берем в погрузку только по согласованию'],['Вагоны из отстоя можно брать под погрузку для А']])
    assert.equal(outstayAllowed(rules),false);
});

test('older multipage PDF can stop after its dated first page, equal and ambiguous times cannot',async()=>{
  let seen=[],closed=0;
  async function scan(time,cutoff){
    seen=[];
    const pages=[page(time,['12345678']),page('', ['87654321'],2)];
    return readWagons([1],{getDocument:()=>({promise:Promise.resolve({
      numPages:2,getPage:async i=>{seen.push(i);return pages[i-1];},destroy(){closed++;}
    })})},undefined,cutoff);
  }
  const stamp='19 декабря 2026 06 час 49 мин',time=Date.UTC(2026,11,19,6,49);
  assert.deepEqual(await scan(stamp,time+1),{olderThanCutoff:time});
  assert.deepEqual(seen,[1]);
  assert.equal((await scan(stamp,time)).wagons.length,2);
  assert.deepEqual(seen,[1,2]);
  assert.equal((await scan(clock,time+1)).wagons.length,2);
  assert.deepEqual(seen,[1,2]);
  assert.equal(closed,3);
});

for(const ext of ['ods','xlsx','xlsm']){
  test(ext+' excludes hidden orders and limits, keeps dated instructions out of the period',async()=>{
    const load=state=>readOrders(sample(ext,state),'demo.'+ext,sax);
    const wagons=Array.from({length:3},(_,i)=>({number:String(10101010+i),kind:'ПВ',owner:'ФГК аг',
      direction:'',cargo:'ПОРОЖ',state:'Исправный',path:'5',hours:42-i}));
    const picked=d=>makePlan(d,{wagons},[d.orders.at(-1).id]).rows.at(-1).proposed;
    const visible=await load('visible');
    assert.equal(visible.orders.length,2);
    assert.equal(visible.outstay_allowed,false);
    assert.equal(picked(visible),1);
    const d=await load('hidden');
    assert.deepEqual(d.orders.map(o=>o.id),[ext==='ods'?'Лист:10':'Лист:9']);
    assert.deepEqual(d.notes,['Вагоны из отстоя берем в погрузку','Накопление ПВ, отгрузка после 08.01.2027г']);
    assert.deepEqual(d.dates,['01.01.2027','02.01.2027 — 12.01.2027']);
    assert.equal(d.outstay_allowed,true);
    assert.equal(picked(d),3);
  });
}
