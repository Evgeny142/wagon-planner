/** Local parsers. Input buffers never leave this module or browser memory. */
export const clean=v=>String(v??'').replace(/\s+/gu,' ').trim();
export const key=v=>clean(v).toLocaleLowerCase('ru').replace(/ё/g,'е');
const ownerToken=v=>key(v).replace(/[\s.]+/gu,'');
// The PDF distinguishes the wagon type in the owner label. Keep the
// original label for display and the type check, but unify FGK ownership.
const fgkInnov=/^фгка[гк]иннов(?:ац(?:ионн[а-я]*)?)?$/u;
export const innovativeOwner=v=>fgkInnov.test(ownerToken(v));
export function ownerKey(v){
  const token=ownerToken(v);
  if(innovativeOwner(v)||/^фгка[гк]$/u.test(token))return 'фгкаг';
  // Abbreviation in the dispatch and full label in the PDF, confirmed by operator.
  if(token==='тлрус'||token==='транлогрус')return 'транлогрус';
  return token;
}
export const onlyUniversal=v=>/только\s+универсальн[а-я]*|иннов[а-я.]*\s*(?:вагон[а-я.]*\s*)?(?:не\s+(?:брать|берем|грузить|грузим|допуск[а-я]*)|запрещ[а-я]*)|(?:не\s+(?:брать|берем|грузить|грузим|допуск[а-я]*)|запрещ[а-я]*)\s+иннов[а-я.]*|без\s+иннов[а-я.]*/u.test(key(v));
export const directionKey=v=>key(v).replace(/\s*\(\s*\d+\s*\)\s*$/u,'').trim();
export function fractionKey(v){
  let s=key(v).replace(/\s/gu,'').replace(/[–—]/gu,'-');
  return s.includes('бх')?'бх':s.replace(/^щ(?:ебень)?/u,'').replace(/[/*]/gu,'-').replace(/,/g,'.');
}
export function ownerParts(v){
  const raw=clean(v), complex=/\d|\(|\)|оборудован|подход/iu.test(raw);
  const owners=[...new Set(raw.split(/[+;]/u).filter(x=>!/оборудован/iu.test(x)).map(x=>x.trim().replace(/^\d+\s*:\s*/u,'').replace(/^\d+\s*(?:ваг\.?\s*)?/iu,'').replace(/\s*\([^)]*\)\s*$/u,'').trim()).filter(Boolean))];
  return {owners,complex};
}
/** Recognize explicit owner quantities, not arbitrary numbers in free text.
 * Additional quotas are caps on the new pick, not on the original group.
 * Whole-order quotas describe the completed composition. */
export function ownerLimits(value,quantity){
  const raw=clean(value);
  if(!/\d/u.test(raw))return null;
  const invalid={mode:'unresolved'};
  const parts=raw.split(/[+;]/u).map(clean);
  if(parts.some(x=>!x))return invalid;
  let mode='total',prepared=0;
  const base=parts[0]?.match(/^(\d+)\s*(?:ваг(?:\.|онов|она|он)?\s*)?(?:оборудован[а-я]*|нагружен[а-я]*|погружен[а-я]*)\.?$/iu);
  if(base){mode='additional';prepared=Number(base[1]);parts.shift();}
  if(!parts.length||!Number.isSafeInteger(prepared)||prepared<0||prepared>quantity)return invalid;
  const expected=quantity-prepared;
  const header=parts[0].match(/^(\d+)\s*:\s*/u);
  if(header){
    if(Number(header[1])!==expected)return invalid;
    parts[0]=parts[0].slice(header[0].length);
  }
  const limits=new Map();
  for(const part of parts){
    const m=part.match(/^(\d+)\s*(?:ваг\.\s*|ваг(?:онов|она|он)?\s+)?(.+)$/iu);
    if(!m||/\([^)]*\d[^)]*\)/u.test(m[2]))return invalid;
    const count=Number(m[1]),label=clean(m[2].replace(/\s*\([^)]*\)\s*$/u,''));
    // Do not guess whether extra text or numbers are a quota expression.
    if(!Number.isSafeInteger(count)||count<0||count>quantity||!label||/\d|[:()=<>/]|оборудован|нагружен|не более|только/iu.test(label))return invalid;
    const k=ownerKey(label);
    if(!k)return invalid;
    const prev=limits.get(k);
    limits.set(k,{key:k,label:prev?.label??label,count:(prev?.count??0)+count});
  }
  const entries=[...limits.values()];
  if(entries.reduce((n,x)=>n+x.count,0)!==expected)return invalid;
  return {mode,prepared,entries};
}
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
// Queue and strict window are independent, even when both occur in one note.
export function orderTiming(o){
  const note=key(o.note).replace(/№/gu,'#').normalize('NFKC').toLowerCase();
  const roman=['','i','ii','iii','iv','v','vi','vii','viii','ix','x'];
  const token=note.match(/(?:^|[^\p{L}\d])([ivx]+|[1-9]\d?)(?:\s*[-–]?\s*(?:я|ая|й|ой))?\s*очередь(?!\p{L})/u)?.[1]
    ??note.match(/(?:^|[^\p{L}])очередь\s*[:№#]?\s*([ivx]+|[1-9]\d?)(?![\p{L}\d])/u)?.[1];
  const queue=Number(token)||Math.max(0,roman.indexOf(token));
  const queueLabel=queue?(roman[queue]?.toUpperCase()||queue)+' очередь':'';
  const strict=/(?:^|[^\p{L}])строго(?!\p{L})/u;
  const line=[note,key(o.load_date)].find(s=>strict.test(s));
  if(!line)return {queue,queueLabel};
  const source=line.replace(strict,' ').trim();
  const text=/\d\s*[./]\s*\d/u.test(source)?source:key(o.load_date);
  const dates=[...text.matchAll(/(?<![\d./])(?:(\d{1,2})(?:[./](\d{1,2})(?:[./](\d{4}))?)?\s*[-–—]\s*)?(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?!\d|[./]\d)/gu)];
  const window=dates.length===1&&!/(?:^|\s)(?:до|после|с|не ранее|не позднее)\s+\d/u.test(text)?dates[0]:null;
  return {queue,queueLabel,strictLabel:window?'Строго '+window[0].replace(/\s*[-–—]\s*/gu,'–'):'Строго · сверить',window:window?.slice(1).map(n=>n==null?null:Number(n))??null};
}
async function getRows(data,name,saxLib){
  const z=zipReader(data), out=[];
  if(/\.ods$/iu.test(name)){
    const content=await z.get('content.xml');if(!content)throw Error('Не найден content.xml.');
    for(const sheet of all(xml(content,saxLib),'table')){
      if(!attr(sheet,'name'))continue;
      let rowno=0;
      for(const row of all(sheet,'table-row')){
        const vals=[];
        for(const c of row.children){
          if(!['table-cell','covered-table-cell'].includes(local(c)))continue;
          const n=Math.min(Number(attr(c,'number-columns-repeated')||1),100-vals.length);
          const val=clean(children(c,'p').map(text).join(' ')||attr(c,'value')||'');
          for(let j=0;j<n;j++)vals.push(val);
        }
        const repeat=Number(attr(row,'number-rows-repeated')||1);if(!Number.isSafeInteger(repeat)||repeat<1)throw Error('Неверные повторения строк.');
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
      const target=rels.get(attr(sheet,'r:id'));if(!target||target.includes('..')||/^[a-z]+:/i.test(target))throw Error('Неподдерживаемая ссылка листа.');
      const path=target.startsWith('/')?target.slice(1):'xl/'+target;
      const content=await z.get(path);if(!content)throw Error('Не найден лист '+attr(sheet,'name'));
      const r=all(xml(content,saxLib),'row');if(r.length>15000)throw Error('Слишком много строк.');
      for(const [idx,row] of r.entries()){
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
    if(/^\d{6,14}(?:\.0)?$/u.test(req)){
      const q=get('quantity').replace(/\s/gu,'').replace(',','.');
      const qty=Number(q);if(!/^\d+(?:\.0+)?$/u.test(q)||!Number.isSafeInteger(qty)||qty<1||qty>10000)throw Error('Неверное количество: строка '+rowno);
      const row=Object.fromEntries(Object.keys(columns).filter(k=>!['request','quantity'].includes(k)).map(k=>[k,get(k)]));
      const parsed=ownerParts(row.owners_raw),limits=ownerLimits(row.owners_raw,qty);
      const owners=limits?.entries?limits.entries.map(e=>e.label):parsed.owners,complex=parsed.complex;
      if(!row.destination||!row.fraction||!owners.length||!row.kind)throw Error('Неполные данные наряда: строка '+rowno);
      orders.push({...row,id:sheet+':'+rowno,request:req.replace(/\.0$/u,''),quantity:qty,owners,complex,section,timing:orderTiming(row)});
    }else{
      const c=get('request');if(c){if(/\d{2}\.\d{2}\.\d{4}/u.test(c))dates.push(c);else if(/(?:вагон|долгосто|не более|заказ|иннов|только\s+универсальн)/iu.test(c))notes.push(c);else if(c.length<=100)section=c;}
      // Quota instructions may also occupy merged cells outside the request column.
      for(const value of cells)if(/иннов|только\s+универсальн/iu.test(value))notes.push(value);
    }
  }
  if(!orders.length)throw Error('Не найдено ни одной строки наряда. Проверьте формат разнарядки.');
  return {orders,notes:[...new Set(notes)],dates:[...new Set(dates)],outstay_allowed:notes.some(n=>/отстой/iu.test(n)&&/бер[её]м\s+в\s+погрузку/iu.test(n))&&!notes.some(n=>/отстой/iu.test(n)&&/не\s+(?:бер[её]м|брать|грузим)/iu.test(n))};
}

export async function readWagons(data,pdf,onProgress=()=>{}){
  const doc=await pdf.getDocument({data:bytes(data),isEvalSupported:false,useSystemFonts:true,disableFontFace:true,useWasm:false}).promise;
  const wagons=new Map();let stamp='';
  try{
    if(!doc.numPages||doc.numPages>300)throw Error('Неверное количество страниц PDF.');
    for(let pageNo=1;pageNo<=doc.numPages;pageNo++){
      onProgress(pageNo,doc.numPages);
      const page=await doc.getPage(pageNo), content=await page.getTextContent();
      const items=content.items.filter(i=>i.str?.trim()&&i.transform).map(i=>({s:clean(i.str),x:i.transform[4],y:i.transform[5],cx:i.transform[4]+i.width/2,w:i.width}));
      if(!stamp)stamp=items.find(i=>key(i.s).includes('простой вагонов на'))?.s||'';
      const owner=items.find(i=>key(i.s)==='владелец');
      if(!owner)throw Error('Страница '+pageNo+': не найдена шапка таблицы. Нужен текстовый PDF-отчёт.');
      const heads=items.filter(i=>Math.abs(i.y-owner.y)<14);
      const h=label=>heads.find(i=>key(i.s)===key(label));
      const nums=heads.filter(i=>i.s==='№').sort((a,b)=>a.cx-b.cx);
      const headers=[owner,nums[0],h('Вид'),h('Разме'),h('испр'),h('Дата'),h('Время'),h('Простой,'),h('Пере-й,'),h('Вид груза'),h('Направление'),h('Станция'),h('Путь'),h('Клиент'),nums[1],nums[2]];
      if(headers.some(x=>!x)||headers.some((x,i)=>i>0&&x.cx<=headers[i-1].cx))throw Error('Страница '+pageNo+': изменилась структура таблицы.');
      const bottom=Math.min(...headers.map(x=>x.y))-2.5;
      const byY=[];
      for(const item of items.filter(i=>i.y<bottom).sort((a,b)=>b.y-a.y||a.x-b.x)){
        let r=byY.at(-1);if(!r||Math.abs(r.y-item.y)>1.5){r={y:item.y,items:[]};byY.push(r);}r.items.push(item);
      }
      const col=it=>headers.reduce((best,h,i)=>Math.abs(h.cx-it.cx)<Math.abs(headers[best].cx-it.cx)?i:best,0);
      let found=0;
      for(const line of byY){
        const arr=Array.from({length:16},()=>[]);
        for(const it of line.items.sort((a,b)=>a.x-b.x))arr[col(it)].push(it.s);
        const row=arr.map(a=>a.join(' '));
        if(!/^\d{8}$/u.test(row[1])){if(/\d{5,}/u.test(row[1]))throw Error('Страница '+pageNo+': номер вагона не распознан.');continue;}
        const [owner,number,kind,mark,state,date,time,hours,,cargo,direction,station,path]=row;
        if(!owner||!kind||!state||!cargo||!path||!/^\d+$/u.test(hours))throw Error('Страница '+pageNo+': неполные данные вагона '+number);
        const w={number,owner,kind,state,arrival:date+' '+time,hours:Number(hours),cargo,direction,station,path:path.replace(/^путь\s+/iu,''),mark};
        if(!Number.isSafeInteger(w.hours)||w.hours>10000000)throw Error('Неверный простой.');
        if(wagons.has(number)&&JSON.stringify(wagons.get(number))!==JSON.stringify(w))throw Error('Противоречивые записи вагона '+number);
        wagons.set(number,w);found++;
      }
      if(!found)throw Error('Страница '+pageNo+': не найдено ни одного вагона.');
      page.cleanup();
    }
  }finally{await doc.destroy();}
  if(!stamp||!wagons.size)throw Error('Не найден отчёт «Простой вагонов» с датой.');
  return {wagons:[...wagons.values()],stamp};
}
