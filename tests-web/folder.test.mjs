import test from 'node:test';
import assert from 'node:assert/strict';
import {documentKind,folderFiles,folderCatalog,dispatchDate,newerOrder,newerReport} from '../docs/folder.mjs';

const file=(name,lastModified,data,size=10)=>({name,lastModified,size,data});
const order=(day,period=day)=>({dates:[day+'.12.2026',period+'.12.2026 — 31.12.2026']});
const report=(day,hour=7)=>({stamp:'Простой вагонов на '+day+' декабря '+hour+' час 01 мин',wagons:[]});
const read=async(kind,f)=>({data:f.data,fingerprint:kind==='orders'?JSON.stringify(f.data):undefined});
test('directory reader lists only relevant top-level regular files, never subfolders or office locks',async()=>{
  const names=['~$a.xlsx','.lock.ods','foo.ods.crdownload','d.xls','1.ODS','a.XlSm','3.xlsx','a.PDF','data.csv'];
  const folder={async *values(){
    yield {kind:'directory',name:'other.pdf'};
    for(const name of names)yield {kind:'file',name,getFile:async()=>({name})};
    yield {kind:'file',name:'vanished.pdf',getFile:async()=>{throw new DOMException('gone','NotFoundError');}};
  }};
  assert.equal(documentKind('x.pdf.part'),'');
  assert.deepEqual((await folderFiles(folder)).map(f=>f.name),['1.ODS','a.XlSm','3.xlsx','a.PDF']);
});
test('report timestamp and dispatch dates beat modification time, arbitrary names and copy order',async()=>{
  const calls=[];
  const scan=folderCatalog((k,f)=>{calls.push(f.name);return read(k,f);});
  const files=[file('a.ods',10,order(25,26)),file('b.xlsx',20,order(18,19)),
    file('stock-23.pdf',30,report(19)),file('stock-06.pdf',5,report(26)),file('other.pdf',7,report(26,6))];
  const pair=await scan(files,null);
  assert.equal(pair.orders.name,'a.ods');
  assert.equal(pair.wagons.name,'stock-06.pdf');
  await scan(files.reverse(),pair.orders.data);
  assert.equal(calls.length,5);
  files.push(file('copy.pdf',100,report(19)));
  assert.equal((await scan(files,pair.orders.data)).wagons.name,'stock-06.pdf');
  assert.equal(calls.length,6);
  files.push(file('export.pdf',1,report(26,10)));
  assert.equal((await scan(files,pair.orders.data)).wagons.name,'export.pdf');
  assert.equal(calls.length,7);
});
test('a replaced report is read again, deleted candidates disappear, invalid documents cannot displace good ones',async()=>{
  const scan=folderCatalog(async(k,f)=>{if(!f.data)throw Error('damaged');return read(k,f);});
  const bad=file('bad.pdf',60,null),d=order(25);
  const old=file('base.pdf',1,report(19)),now=file('export.pdf',2,report(26));
  const first=await scan([old,bad,now],d);
  assert.equal(first.errors.length,1);assert.equal(first.wagons.name,now.name);
  const second=await scan([old,file('export.pdf',9,report(27)),file('empty.pdf',8,{},0)],d);
  assert.equal(second.wagons.data.stamp,report(27).stamp);assert.equal(second.errors.length,1);
  const next=await scan([old],d);
  assert.equal(next.wagons.name,'base.pdf');
  assert.equal(newerReport(next.wagons,d,second.wagons.data),false);
  assert.equal((await scan([],d)).wagons,undefined);
});
test('same dispatch content under a new name, older dispatch and equal timestamps do not disturb current work',()=>{
  const d=order(25,26);
  assert.equal(newerOrder({data:d,fingerprint:'A',modified:300},d,'A',1),false);
  assert.equal(newerOrder({data:d,fingerprint:'B',modified:300},d,'A',1),true);
  assert.equal(newerOrder({data:order(19),fingerprint:'C',modified:400},d,'A',1),false);
  assert.equal(newerOrder({data:order(25,27),fingerprint:'C',modified:0},d,'A',1),true);
  assert.equal(newerOrder({data:order(25),fingerprint:'C',modified:400},d,'A',1),false);
  assert.equal(newerReport({data:report(26)},d,report(26)),false);
  assert.equal(newerReport({data:report(26,8)},d,report(26)),true);
  assert.deepEqual(dispatchDate({dates:['31.02.2026']}),[0,0]);
});
test('ambiguous undated PDF is skipped and cancellation prevents a stale scan from becoming current',async()=>{
  const scan=folderCatalog(read);
  const f=file('report.pdf',1,report(26));
  assert.equal((await scan([f],null)).wagons,undefined);
  assert.equal(await scan([f],order(25),()=>false),null);
  assert.equal((await scan([f],order(25))).wagons.name,f.name);
});
test('permission loss is surfaced rather than mistaken for an empty directory',async()=>{
  const e=new DOMException('denied','NotAllowedError');
  await assert.rejects(folderFiles({async *values(){yield {kind:'file',name:'w.pdf',getFile:async()=>{throw e;}};}}),{name:e.name});
  await assert.rejects(folderCatalog(async()=>{throw e;})([file('a.xlsx',1,{})]),{name:e.name});
});
