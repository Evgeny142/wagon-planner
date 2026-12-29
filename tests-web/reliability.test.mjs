import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan} from '../docs/planner.mjs';
import {folderCatalog,folderFiles} from '../docs/folder.mjs';
import {calculateSnapshot} from '../docs/calculation.mjs';

const order=(id,owner='А',note='')=>({id:String(id),quantity:2,destination:'Пункт',kind:'ПВ',owners:[owner],fraction:'5-20',note});
const wagon=(i,owner,direction='')=>({number:String(10000000+i),owner,hours:i+1,direction,cargo:direction?'Щ5/20':'ПОРОЖ',path:'5',kind:'ПВ',state:'Исправный',station:'S'});
const file=(name,lastModified)=>({name,size:1024,lastModified});
test('retained FGK group is revalidated against local type limits after growth',()=>{
  const dispatch={orders:[order('A','ФГК аг','Только универсальные'),order('B','ФГК аг')],notes:['Пункт не более 2 инновационных']};
  const a=wagon(1,'ФГК аг','Пункт(1)'),b=wagon(2,'ФГК аг иннов','Пункт(1)');
  const old=makePlan(dispatch,{wagons:[a]});
  assert.equal(old.rows[0].assigned,1);
  const report={wagons:[a,b]};
  const refresh=makePlan(dispatch,report,[],{},{},[],[],old);
  assert.deepEqual(refresh.rows.map(r=>r.assigned),[0,2]);
  assert.deepEqual(refresh.matches,makePlan(dispatch,report).matches);
  const manual=makePlan(dispatch,report,[],old.matches,{},[],[],old);
  assert.equal(manual.rows[0].assigned,0);
  assert.equal(manual.reviews.length,1);
});
test('initial batch with other owners may be confirmed manually without consuming additional shares',()=>{
  const o={...order(1),quantity:4,complex:true,owners:['А','Б'],owners_raw:'2 оборудовано + 2: 1 А + 1 Б'};
  const d={orders:[o],notes:[]};
  const r={wagons:[wagon(1,'Другой','Пункт'),wagon(2,'Другой','Пункт'),wagon(3,'А'),wagon(4,'Б')]};
  const first=makePlan(d,r);
  assert.equal(first.rows[0].assigned,0);
  assert.equal(first.reviews[0].options[0].id,o.id);
  const manual=makePlan(d,r,[o.id],{[first.reviews[0].id]:o.id},{[o.id]:o.owners});
  assert.deepEqual([manual.rows[0].assigned,manual.rows[0].proposed],[2,2]);
});
test('many equivalent demands do not consume the search budget for an independent owner',()=>{
  const orders=Array.from({length:20},(_,i)=>order(i)).concat(order(20,'Б'));
  const wagons=Array.from({length:40},(_,i)=>wagon(i,i<20?'А':'Б'));
  const plan=makePlan({orders,notes:[]},{wagons},orders.map(o=>o.id));
  assert.equal(plan.rows.filter(r=>r.state==='possible').length,11);
  assert.equal(new Set(plan.rows.flatMap(r=>r.wagons.map(w=>w.number))).size,22);
  assert.deepEqual(plan.rows.at(-1).wagons.map(w=>w.hours),[40,39]);
});
test('independent orders do not count toward another component’s safety limit',()=>{
  const orders=Array.from({length:85},(_,i)=>({...order(i,'Оператор'+i),quantity:1}));
  const wagons=orders.map((o,i)=>wagon(i,o.owners[0]));
  const plan=makePlan({orders,notes:[]},{wagons},orders.map(o=>o.id));
  assert.equal(plan.rows.filter(r=>r.proposed===1).length,orders.length);
});
test('calculation superseded during first pass cannot publish results or schedule a second pass',async()=>{
  const previous={rows:[{id:'a',state:'complete'}]};
  let runs=0;
  const result=await calculateSnapshot(async()=>{runs++;return {rows:[{id:'a',state:'short'}]};},{holds:[]},previous,{},()=>false);
  assert.equal(result,null);assert.equal(runs,1);
});
test('a failed second pass cannot mutate live holds, successful retry publishes both',async()=>{
  const input={holds:['b']},previous={rows:[{id:'a',state:'complete'}]};
  const calc=async args=>({rows:[{id:'a',state:args[5].includes('a')?'review':'short'}]});
  await assert.rejects(calculateSnapshot(async args=>{
    if(args[5].includes('a'))throw Error('interrupted');
    return calc(args);
  },input,previous,{},()=>true),/interrupted/);
  assert.deepEqual(input.holds,['b']);
  const out=await calculateSnapshot(calc,input,previous,{},()=>true);
  assert.deepEqual([...out.holds],['b','a']);
  assert.equal(out.result.rows[0].state,'review');
});
test('quota failure preserves the previous successful snapshot',async t=>{
  replaceGlobal(t,'location',{pathname:'/test'});
  const data=new Map();
  replaceGlobal(t,'sessionStorage',{setItem(k,v){if(data.has(k))throw Error('quota');data.set(k,v);},getItem:k=>data.get(k),removeItem:k=>data.delete(k)});
  const {storeWork,readWork}=await import('../docs/session.mjs');
  const first={dispatch:{orders:[order('a')]},selected:['a']};
  assert.ok(storeWork(first));assert.equal(storeWork({...first,selected:[]}),false);
  assert.deepEqual(readWork(),first);
});
test('temporary errors on an old file are retried and a manual check skips backoff',async()=>{
  let tries=0;
  const scan=folderCatalog(async()=>{if(++tries<3)throw Error('busy');return {data:{dates:['25.12.2026']}};});
  const files=[file('one.ods',100)];
  for(let i=0;i<3;i++)assert.equal((await scan(files)).errors.length,1);
  assert.equal(tries,2);
  assert.ok((await scan(files,null,()=>true,true)).orders);
  assert.equal(tries,3);
});
test('a locked file does not prevent other valid files from being considered',async()=>{
  const files=await folderFiles({async *values(){
    yield {kind:'file',name:'a.pdf',getFile:async()=>{throw Error('busy');}};
    yield {kind:'file',name:'b.ods',getFile:async()=>file('b.ods',1)};
  }});
  const out=await folderCatalog(async()=>({data:{dates:['26.12.2026']}}))(files);
  assert.equal(out.errors[0].name,'a.pdf');assert.equal(out.orders.name,'b.ods');
});
test('skipped PDF is parsed in full when the newer one disappears, independent years stay cached',async()=>{
  const calls=[],recent=file('f.pdf',100),old=file('e.pdf',1);
  const scan=folderCatalog(async(k,f,progress,cutoff)=>{
    calls.push(f.name);
    if(f===old&&cutoff)return {data:{olderThanCutoff:Date.UTC(2026,11,19,7,1)}};
    return {data:{stamp:(f===old?'19':'26')+'.12.2026 07:01',wagons:[]}};
  });
  assert.equal((await scan([old,recent],{dates:['25.12.2026']})).wagons.name,'f.pdf');
  await scan([old,recent],{dates:['26.12.2026']});
  assert.equal(calls.length,2);
  assert.equal((await scan([old])).wagons.name,'e.pdf');
  assert.deepEqual(calls,['f.pdf','e.pdf','e.pdf']);
});

function replaceGlobal(t,name,value){
  const before=Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{value,configurable:true});
  t.after(()=>{if(before)Object.defineProperty(globalThis,name,before);else delete globalThis[name];});
}
test('a pending dispatch allows an automatic PDF update before the operator decides',async t=>{
  const {folderController}=await import('../docs/folders.mjs');
  replaceGlobal(t,'window',{});
  replaceGlobal(t,'document',{addEventListener(){},querySelector(){return null;}});
  replaceGlobal(t,'setInterval',()=>0);
  const fields={};
  const $=name=>fields[name]??={addEventListener(type,fn){this[type]=fn;},getAttribute(){return null;}};
  const initial={dates:['19.12.2026']},next={dates:['26.12.2026']};
  const data={orders:next,wagons:{stamp:'26.12.2026 10:00',wagons:[]}};
  const state={dispatch:initial,report:{stamp:'19.12.2026 09:00'},files:{}};
  const applied=[];
  folderController({$,getState:()=>state,readDocument:async k=>({data:data[k]}),
    importFile:async(k,file)=>{applied.push(k);state[k==='orders'?'dispatch':'report']=file.data;return true;},startPlan:async()=>true});
  await $('folderInput').change({target:{files:[file('new.ods',2),file('new.pdf',3)]}});
  assert.equal($('acceptDispatch').hidden,false);
  assert.deepEqual(applied,['wagons']);
  assert.equal(state.dispatch,initial);
  await $('acceptDispatch').onclick();
  assert.equal(state.dispatch,next);
  assert.deepEqual(applied,['wagons','orders']);
});
