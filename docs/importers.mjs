import {clean,key,ownerParts,ownerLimits} from './rules.mjs?v=24';
import {orderTiming,parseStamp} from './timing.mjs?v=24';
export {clean,key,ownerParts,ownerLimits,ownerKey,innovativeOwner,onlyUniversal,directionKey,fractionKey} from './rules.mjs?v=24';
export {orderTiming} from './timing.mjs?v=24';
const MAX=30*1024*1024, TOTAL=100*1024*1024;
function bytes(data){const b=new Uint8Array(data);if(!b.length||b.length>MAX)throw Error('Файл пуст или больше 30 МБ.');return b;}
function xml(data,saxLib){
  if(/<!DOCTYPE|<!ENTITY/iu.test(data))throw Error('Небезопасный XML в документе.');
  if(!saxLib?.parser)throw Error('Не загружена библиотека XML.');
  const root={name:'#root',attrs:{},children:[],parts:[]}, stack=[root];
  const p=saxLib.parser(true,{xmlns:false,trim:false});
  p.onopentag=t=>{const node={name:t.name,attrs:t.attributes,children:[],parts:[]};stack.at(-1).children.push(node);stack.at(-1).parts.push(node);stack.push(node);};
  p.ontext=p.oncdata=t=>{stack.at(-1).parts.push(t);};
  p.onclosetag=()=>stack.pop();
  p.onerror=e=>{throw Error('Не удалось прочитать XML таблицы: '+e.message.split('\n')[0]);};
  p.write(data).close();return root;
}
const local=n=>String(n.name??'').split(':').at(-1);
const children=(n,name)=>n?.children.filter(x=>local(x)===name)||[];
const first=(n,name)=>children(n,name)[0];
function all(n,name){let out=[];for(const c of n.children){if(local(c)===name)out.push(c);out=out.concat(all(c,name));}return out;}
const attr=(n,k)=>n?.attrs[k]??n?.attrs[Object.keys(n?.attrs||{}).find(a=>a.split(':').at(-1)===k)];
const text=n=>n?n.parts.map(p=>typeof p==='string'?p:text(p)).join(''):'';
const utf8=new TextDecoder('utf-8',{fatal:true});
const crcTable=Uint32Array.from({length:256},(_,i)=>{let r=i;for(let j=0;j<8;j++)r=r&1?0xedb88320^(r>>>1):r>>>1;return r>>>0;});
function crc(b){let c=0xffffffff;for(const v of b)c=crcTable[(c^v)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
export function zipReader(data){
  const b=bytes(data),v=new DataView(b.buffer,b.byteOffset,b.byteLength),u16=i=>v.getUint16(i,true),u32=i=>v.getUint32(i,true);
  let e=-1;for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(u32(i)===0x06054b50&&i+22+u16(i+20)===b.length){e=i;break;}
  if(e<0||u16(e+4)||u16(e+6))throw Error('Неподдерживаемый архив таблицы.');
  const count=u16(e+10),len=u32(e+12),start=u32(e+16);
  if(count>2000||start+len>e||count!==u16(e+8))throw Error('Архив повреждён или слишком велик.');
  const entries=new Map();let pos=start,total=0;
  for(let i=0;i<count;i++){
    if(pos+46>b.length||u32(pos)!==0x02014b50)throw Error('Повреждён каталог архива.');
    const flags=u16(pos+8),method=u16(pos+10),sum=u32(pos+16),compressed=u32(pos+20),size=u32(pos+24),nameLen=u16(pos+28),extra=u16(pos+30),comment=u16(pos+32),offset=u32(pos+42);
    if(pos+46+nameLen+extra+comment>b.length)throw Error('Повреждён каталог архива.');
    const name=utf8.decode(b.subarray(pos+46,pos+46+nameLen));
    total+=size;
    if(total>TOTAL||size>MAX||(flags&1)||!(method===0||method===8)||entries.has(name))throw Error('Неподдерживаемый или слишком большой архив.');
    entries.set(name,{method,sum,compressed,size,offset});pos+=46+nameLen+extra+comment;
  }
  async function get(name){
    const x=entries.get(name);if(!x)return null;
    const o=x.offset;if(o+30>b.length||u32(o)!==0x04034b50)throw Error('Повреждён файл в архиве.');
    const s=o+30+u16(o+26)+u16(o+28);
    if(s+x.compressed>b.length)throw Error('Архив обрезан.');
    const raw=b.subarray(s,s+x.compressed);let out;
    if(x.method===0)out=raw;
    else{
      if(typeof DecompressionStream!=='function')throw Error('Для открытия таблицы нужен современный Chrome или Edge.');
      let stream;try{stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));}catch{throw Error('Браузер не поддерживает распаковку таблиц. Используйте актуальный Chrome или Edge.');}
      const reader=stream.getReader(), chunks=[];let n=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>x.size||n>MAX){await reader.cancel();throw Error('Превышен размер файла в архиве.');}chunks.push(value);}}finally{reader.releaseLock();}
      out=new Uint8Array(n);let p=0;for(const c of chunks){out.set(c,p);p+=c.length;}
    }
    if(out.length!==x.size||crc(out)!==x.sum)throw Error('Архив таблицы повреждён.');
    return utf8.decode(out);
  }
  return {get,has:name=>entries.has(name)};
}
// Keep original row numbers, including repeated and hidden ODS rows.
function* odsRows(parent,collapsed=false){
  for(const node of parent.children){
    const type=local(node);
    if(type==='table-row'){
      const hidden=collapsed||['collapse','filter'].includes(attr(node,'visibility'));
      yield [node,hidden];
    }else if(['table-row-group','table-header-rows','table-rows'].includes(type)){
      yield* odsRows(node,collapsed||/^(false|0)$/iu.test(attr(node,'display')));
    }
  }
}
async function getRows(data,name,saxLib){
  const z=zipReader(data), out=[];
  if(/\.ods$/iu.test(name)){
    const content=await z.get('content.xml');if(!content)throw Error('Не найден content.xml.');
    const doc=xml(content,saxLib);
    const hiddenSheets=new Set(all(doc,'style').filter(style=>
      /^(false|0)$/iu.test(attr(first(style,'table-properties'),'display'))).map(style=>attr(style,'name')));
    for(const sheet of all(doc,'table')){
      if(!attr(sheet,'name')||hiddenSheets.has(attr(sheet,'style-name')))continue;
      let rowno=0;
      for(const [row,hidden] of odsRows(sheet)){
        const repeat=Number(attr(row,'number-rows-repeated')||1);
        if(!Number.isSafeInteger(repeat)||repeat<1)throw Error('Неверные повторения строк.');
        if(hidden){rowno+=repeat;continue;}
        const vals=[];
        for(const c of row.children){
          if(!['table-cell','covered-table-cell'].includes(local(c)))continue;
          const n=Math.min(Number(attr(c,'number-columns-repeated')||1),100-vals.length);
          const val=clean(children(c,'p').map(text).join(' ')||attr(c,'value')||'');
          for(let j=0;j<n;j++)vals.push(val);
        }
        if(vals.some(Boolean)){if(rowno+repeat>15000)throw Error('Слишком много строк.');for(let j=0;j<repeat;j++)out.push([attr(sheet,'name'),rowno+j+1,vals]);}rowno+=repeat;
      }
    }
  }else if(/\.xlsx$|\.xlsm$/iu.test(name)){
    const wb=await z.get('xl/workbook.xml'), rel=await z.get('xl/_rels/workbook.xml.rels');
    if(!wb||!rel)throw Error('Не найден лист Excel.');
    const strings=await z.get('xl/sharedStrings.xml');
    const ss=strings?all(xml(strings,saxLib),'si').map(n=>all(n,'t').map(text).join('')):[];
    const rels=new Map(all(xml(rel,saxLib),'Relationship').map(n=>[attr(n,'Id'),attr(n,'Target')]));
    for(const sheet of all(xml(wb,saxLib),'sheet')){
      if(['hidden','veryHidden'].includes(attr(sheet,'state')))continue;
      const target=rels.get(attr(sheet,'r:id'));if(!target||target.includes('..')||/^[a-z]+:/i.test(target))throw Error('Неподдерживаемая ссылка листа.');
      const path=target.startsWith('/')?target.slice(1):'xl/'+target;
      const content=await z.get(path);if(!content)throw Error('Не найден лист '+attr(sheet,'name'));
      const r=all(xml(content,saxLib),'row');if(r.length>15000)throw Error('Слишком много строк.');
      for(const [idx,row] of r.entries()){
        if(/^(1|true)$/iu.test(attr(row,'hidden'))||Number(attr(row,'ht'))===0)continue;
        const vals=[];let last=-1;
        for(const c of children(row,'c')){
          const ref=attr(c,'r')||'', letters=ref.match(/^[A-Z]+/u)?.[0];
          const col=letters?[...letters].reduce((n,a)=>n*26+a.charCodeAt(0)-64,0)-1:last+1;last=col;
          if(col>=100)continue;
          const t=attr(c,'t'), v=text(first(c,'v'));
          vals[col]=clean(t==='s'?ss[Number(v)]??'':t==='inlineStr'?all(c,'t').map(text).join(''):v);
        }
        out.push([attr(sheet,'name'),Number(attr(row,'r')||idx+1),Array.from({length:vals.length},(_,i)=>vals[i]||'')]);
      }
    }
  }else throw Error('Поддерживаются ODS и XLSX.');
  return out;
}
// Only a general permission in the dispatch can release parked wagons.
// Do not turn conditional instructions or owner-specific exceptions into blanket permission.
const mentionsOutstay=/(?:^|[^\p{L}])отсто[йея](?!\p{L})/iu;
export function outstayAllowed(notes){
  const rules=notes.map(key).filter(n=>mentionsOutstay.test(n));
  if(rules.some(n=>/(?:^|\s)не\s|нельзя|запре[тщ]|исключ|кроме|только|согласован/u.test(n)))return false;
  return rules.some(n=>/^(?:(?:вагоны|пв)\s+)?(?:прибывшие\s+)?(?:(?:в|из)\s+)?отсто[йея]\s+(?:тоже\s+)?(?:берем|(?:можно|разрешено)\s+брать)\s+(?:в|под)\s+погрузку$/u.test(
    n.replace(/[,–—:]/gu,' ').replace(/[.!]+$/u,'').replace(/\s+/gu,' ').trim()));
}

// Only a standalone date or period can set the dispatch clock.
const dateHeading=/^(?:(?:разнарядка|период|дата)(?:\s+погрузки)?\s*[:–—-]?\s*)?(?:(?:на|с|от)\s+)?\d{1,2}[./]\d{1,2}[./]\d{4}(?:\s*г\.?)?(?:\s*(?:[-–—]|по|до)\s*\d{1,2}[./]\d{1,2}[./]\d{4}(?:\s*г\.?)?)?$/iu;
const datedText=value=>/\d{1,2}[./]\d{1,2}[./]\d{4}/u.test(value)&&!dateHeading.test(value);
export async function readOrders(data,name,saxLib=globalThis.sax){
  const rows=await getRows(data,name,saxLib), orders=[],notes=[],dates=[];
  let columns=null,sheetCurrent=null,section='';
  const aliases={request:x=>x.includes('заявк'),valid_until:x=>x.includes('действует'),order:x=>x.includes('наряд'),destination:x=>x.includes('станция назнач'),railway:x=>x.includes('дорога'),consignee:x=>x.includes('грузополуч'),fraction:x=>x.includes('продукц')||x.includes('фракц'),owners_raw:x=>['соб','соб.','собственник','собственники'].includes(x),quantity:x=>x.includes('кол')&&x.includes('ваг'),shipment:x=>x.includes('отправка'),kind:x=>x.includes('род ваг')||x.includes('вид ваг'),load_date:x=>x.includes('дата погруз'),note:x=>x.includes('примечан')};
  for(const [sheet,rowno,cells] of rows){
    if(sheet!==sheetCurrent){columns=null;section='';sheetCurrent=sheet;}
    if(!cells.some(Boolean))continue;
    const low=cells.map(key);
    if(low.some(c=>c.includes('заявк')&&c.includes('№'))&&low.some(c=>c.includes('станция назнач'))){
      columns=Object.fromEntries(Object.entries(aliases).map(([k,fn])=>[k,low.findIndex(fn)]));
      if(['request','order','destination','fraction','owners_raw','quantity','kind'].some(k=>columns[k]<0))throw Error('Не найдены обязательные столбцы на листе '+sheet);
      continue;
    }
    if(!columns)continue;
    const get=k=>cells[columns[k]]||'';
    const req=get('request').replace(/\s/gu,'');
    // Some dispatches contain real orders before a request number is issued.
    // The order column distinguishes them from merged captions and buyer rows.
    const unnumbered=!req&&get('order')&&(get('destination')||get('owners_raw'));
    if(unnumbered||/^\d{6,14}(?:\.0)?$/u.test(req)){
      const q=get('quantity').replace(/\s/gu,'').replace(',','.');
      const qty=Number(q);if(!/^\d+(?:\.0+)?$/u.test(q)||!Number.isSafeInteger(qty)||qty<1||qty>10000)throw Error('Неверное количество: строка '+rowno);
      const row=Object.fromEntries(Object.keys(columns).filter(k=>!['request','quantity'].includes(k)).map(k=>[k,get(k)]));
      const parsed=ownerParts(row.owners_raw),limits=ownerLimits(row.owners_raw,qty);
      const owners=limits?.labels??limits?.entries?.map(e=>e.label)??parsed.owners;
      const complex=parsed.complex&&!limits?.automatic;
      if(!row.destination||!row.fraction||!owners.length||!row.kind)throw Error('Неполные данные наряда: строка '+rowno);
      orders.push({...row,id:sheet+':'+rowno,request:req.replace(/\.0$/u,''),quantity:qty,owners,complex,section,timing:orderTiming(row)});
    }else{
      if(get('destination')&&get('owners_raw')&&/^\d+$/u.test(get('quantity')))
        throw Error('Строка '+rowno+' похожа на наряд, но номер заявки не распознан. Проверьте разнарядку.');
      const c=get('request');
      if(c){
        if(dateHeading.test(c))dates.push(c);
        else if(datedText(c)||mentionsOutstay.test(c)||/вагон|долгосто|не более|заказ|иннов|универсальн|накоплен|отгрузк/iu.test(c))notes.push(c);
        else if(c.length<=100)section=c;
      }
      // Instructions can start outside the request column in merged rows.
      for(const value of cells)if(value&&value!==c&&(mentionsOutstay.test(value)||
        /иннов|универсальн/iu.test(value)||datedText(value)))notes.push(value);
    }
  }
  if(!orders.length)throw Error('Не найдено ни одной строки наряда. Проверьте формат разнарядки.');
  // Keep the source ID for planning. Assign display positions only once, before
  // any filtering or archiving, so identical unnumbered orders stay distinct.
  const unnumberedGroups=new Map();
  for(const order of orders)if(!order.request){
    const group=JSON.stringify([key(order.destination),key(order.order)]);
    if(!unnumberedGroups.has(group))unnumberedGroups.set(group,[]);
    unnumberedGroups.get(group).push(order);
  }
  for(const group of unnumberedGroups.values())if(group.length>1){
    group.forEach((order,i)=>{order.position={index:i+1,total:group.length};});
  }
  return {orders,notes:[...new Set(notes)],dates:[...new Set(dates)],outstay_allowed:outstayAllowed(notes)};
}

// A first page may rule out an older report but never qualifies a winner.
// For titles without a year require dated arrivals on the page and check
// that the implied date agrees with their reported dwell time.
function pageTime(clock,stamp,wagons){
  if(clock.year)return clock.time;
  let time=null;
  for(const w of wagons.values()){
    const m=w.arrival.match(/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{1,2})[:.](\d{2})/u);
    if(!m)continue;
    const t=parseStamp(stamp,{dates:[m[0]]})?.time;
    const arrival=Date.UTC(+m[3],+m[2]-1,+m[1],+m[4],+m[5]);
    if(t==null||time!=null&&t!==time||Math.abs(t-arrival-w.hours*3600000)>86400000)return null;
    time=t;
  }
  return time;
}
export async function readWagons(data,pdf,onProgress=()=>{},cutoff){
  const doc=await pdf.getDocument({data:bytes(data),isEvalSupported:false,useSystemFonts:true,disableFontFace:true,useWasm:false}).promise;
  const wagons=new Map(),warnings=[],counts=[];
  let stamp='',clock=null,total=null,duplicates=0,joined=0;
  const pages=doc.numPages;
  try{
    if(!doc.numPages||doc.numPages>300)throw Error('Неверное количество страниц PDF.');
    for(let pageNo=1;pageNo<=doc.numPages;pageNo++){
      onProgress(pageNo,doc.numPages);
      const page=await doc.getPage(pageNo), content=await page.getTextContent();
      const items=content.items.filter(i=>i.str?.trim()&&i.transform).map(i=>({s:clean(i.str),x:i.transform[4],y:i.transform[5],cx:i.transform[4]+i.width/2,w:i.width}));
      // Some exports print the timestamp on the cover only, others on each page.
      const lines=[];
      for(const it of items.slice().sort((a,b)=>b.y-a.y||a.x-b.x)){
        let line=lines.at(-1);
        if(!line||Math.abs(line.y-it.y)>1.5){line={y:it.y,items:[]};lines.push(line);}
        line.items.push(it);
      }
      for(const line of lines){
        const value=clean(line.items.sort((a,b)=>a.x-b.x).map(i=>i.s).join(' '));
        if(/простой вагонов на/iu.test(value)){
          const parsed=parseStamp(value);
          if(!parsed)throw Error('Страница '+pageNo+'. Не распознаны дата и время отчёта.');
          if(clock&&(['day','month','hour','minute'].some(k=>clock[k]!==parsed[k])||
            clock.year&&parsed.year&&clock.year!==parsed.year))
            throw Error('Страница '+pageNo+'. В одном PDF разные даты или время отчёта.');
          if(!clock||parsed.year){clock=parsed;stamp=value;}
        }
        const count=value.match(/^(?:всего|итого)\s+(?:вагонов|ваг\.?)\s*[:=—–-]?\s*(\d+)\s*$/iu);
        // A page break can separate the last owner subtotal from its wagon rows.
        // Match the entire line so a partial record cannot qualify as a total.
        line.isTotal=!!count||/^итог(?:о)?\s+по\s+влад(?:\.|ельцу)?\s+\d+\s+\d+$/iu.test(value);
        if(count){
          if(total!=null&&total!==Number(count[1]))throw Error('Противоречивые итоги PDF.');
          total=Number(count[1]);
        }
      }
      if(!clock)throw Error('На первой странице PDF нет даты и времени отчёта.');
      const owner=items.find(i=>key(i.s)==='владелец');
      if(!owner)throw Error('Страница '+pageNo+': не найдена шапка таблицы. Нужен текстовый PDF-отчёт.');
      const heads=items.filter(i=>Math.abs(i.y-owner.y)<14);
      const h=label=>heads.find(i=>key(i.s)===key(label));
      const nums=heads.filter(i=>i.s==='№').sort((a,b)=>a.cx-b.cx);
      const headers=[owner,nums[0],h('Вид'),h('Разме'),h('испр'),h('Дата'),h('Время'),h('Простой,'),h('Пере-й,'),h('Вид груза'),h('Направление'),h('Станция'),h('Путь'),h('Клиент'),nums[1],nums[2]];
      if(headers.some(x=>!x)||headers.some((x,i)=>i>0&&x.cx<=headers[i-1].cx))throw Error('Страница '+pageNo+': изменилась структура таблицы.');
      const bottom=Math.min(...headers.map(x=>x.y))-2.5;
      const byY=lines.filter(line=>line.y<bottom);
      const col=it=>headers.reduce((best,h,i)=>Math.abs(h.cx-it.cx)<Math.abs(headers[best].cx-it.cx)?i:best,0);
      let found=0;
      for(const line of byY){
        const arr=Array.from({length:16},()=>[]);
        for(const it of line.items.sort((a,b)=>a.x-b.x))arr[col(it)].push(it.s);
        const row=arr.map(a=>a.join(' '));
        const numberText=row[1].replace(/\s/gu,'');
        if(!/^\d{8}$/u.test(numberText)){
          const summary=/^(?:итог|всего|страниц)/iu.test(line.items[0]?.s||'');
          if(!summary&&(/\d{4}/u.test(numberText)||row[2]&&row[4]||row[7]&&row[9]&&row[12]))
            throw Error('Страница '+pageNo+'. Номер вагона не распознан в строке '+(found+1)+'. Проверьте PDF.');
          continue;
        }
        if(numberText!==row[1])joined++;
        row[1]=numberText;
        const [owner,number,kind,mark,state,date,time,hours,,cargo,direction,station,path]=row;
        if(!owner||!kind||!state||!cargo||!path||!/^\d+$/u.test(hours))throw Error('Страница '+pageNo+': неполные данные вагона '+number);
        const w={number,owner,kind,state,arrival:date+' '+time,hours:Number(hours),cargo,direction,station,path:path.replace(/^путь\s+/iu,''),mark};
        if(!Number.isSafeInteger(w.hours)||w.hours>10000000)throw Error('Неверный простой.');
        if(wagons.has(number)&&JSON.stringify(wagons.get(number))!==JSON.stringify(w))throw Error('Противоречивые записи вагона '+number);
        if(wagons.has(number))duplicates++;
        wagons.set(number,w);found++;
      }
      if(!found){
        const totalsOnly=pageNo===pages&&wagons.size>0&&byY.length>0&&byY.every(line=>line.isTotal);
        if(!totalsOnly)throw Error('Страница '+pageNo+': не найдено ни одного вагона.');
      }
      counts.push(found);page.cleanup();
      if(pageNo===1&&pages>1&&Number.isFinite(cutoff)){
        const time=pageTime(clock,stamp,wagons);
        if(time!=null&&time<cutoff)return {olderThanCutoff:time};
      }
    }
  }finally{await doc.destroy();}
  if(!stamp||!wagons.size)throw Error('Не найден отчёт «Простой вагонов» с датой.');
  if(total!=null&&total!==wagons.size)throw Error('В PDF указано '+total+' вагонов, распознано '+wagons.size+'. Проверьте отчёт.');
  if(duplicates)warnings.push('Повторные строки учтены один раз. Повторов '+duplicates+'.');
  if(joined)warnings.push('Восстановлены номера с пробелами. Количество '+joined+'.');
  return {wagons:[...wagons.values()],stamp,warnings,audit:{pages,counts,total,duplicates,joined}};

}
