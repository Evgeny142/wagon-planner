import {reportTime} from './timing.mjs?v=22';

// Use the issue date, then the start of the dispatch period. A later
// filesystem copy of yesterday's dispatch must not replace today's one.
export function dispatchDate(dispatch){
  const days=[];
  for(const s of dispatch?.dates||[]){
    const match=s.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/u);
    if(!match)continue;
    const [,d,m,y]=match,t=Date.UTC(+y,+m-1,+d),date=new Date(t);
    if(date.getUTCDate()===+d&&date.getUTCMonth()===+m-1)days.push(t);
  }
  return [days[0]??0,days[1]??days[0]??0];
}
function compareOrders(a,b){
  const [day,period]=dispatchDate(a.data),[other,start]=dispatchDate(b.data);
  return day-other||period-start||a.modified-b.modified;
}
export function newerOrder(candidate,dispatch,fingerprint,modified){
  if(!candidate)return false;
  if(!dispatch)return true;
  if(candidate.fingerprint&&candidate.fingerprint===fingerprint)return false;
  if(!candidate.fingerprint&&JSON.stringify(candidate.data)===JSON.stringify(dispatch))return false;
  return compareOrders(candidate,{data:dispatch,modified:modified||0})>0;
}
export function newerReport(candidate,dispatch,report){
  if(!candidate)return false;
  const time=reportTime(dispatch,candidate.data),old=reportTime(dispatch,report);
  return time!=null&&(!report||old!=null&&time>old);
}
export function documentKind(name){
  if(/^(?:[.~]|\$)/u.test(name))return '';
  return /\.(?:ods|xlsx|xlsm)$/iu.test(name)?'orders':/\.pdf$/iu.test(name)?'wagons':'';
}
export async function folderFiles(directory){
  const entries=[];
  for await(const entry of directory.values()){
    if(entry.kind==='file'&&documentKind(entry.name))entries.push(entry);
  }
  const files=[];
  let cursor=0;
  async function collect(){
    while(cursor<entries.length){
      const i=cursor++;
      try{files[i]=await entries[i].getFile();}
      catch(e){
        if(e.name==='NotAllowedError'||e.name==='SecurityError')throw e;
        if(e.name!=='NotFoundError')files[i]={name:entries[i].name,readError:e};
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(entries.length,6)},collect));
  return files.filter(Boolean);
}

// Only the latest valid pair is retained in memory. All other valid files
// need just a timestamp for subsequent polls. Never cache file contents in IDB.
export function folderCatalog(read){
  let index=new Map(),best={};
  return async function scan(files,current,active=()=>true,manual=false){
    const next=new Map(),found={},errors=[];
    const sorted=files.filter(f=>documentKind(f.name)).sort((a,b)=>b.lastModified-a.lastModified||a.name.localeCompare(b.name,'ru',{numeric:true}));
    for(const kind of ['orders','wagons']){
      const ref=found.orders?.data||current;
      const anchor=kind==='wagons'?dispatchDate(ref).join('/'):'';
      const rank=(a,b)=>kind==='orders'?compareOrders(a,b):a.time-b.time||a.modified-b.modified;
      const key=file=>JSON.stringify([file.name,file.size,file.lastModified]);
      // Visit the previous winner first even if someone copied an older
      // report into the directory later. Skip the rest by cached metadata.
      const winner=sorted.find(file=>key(file)===best[kind]?.id);
      for(const file of winner?[winner,...sorted.filter(f=>f!==winner)]:sorted){
        if(!active())return null;
        if(documentKind(file.name)!==kind)continue;
        const id=key(file);
        // Only reports whose year comes from the dispatch need a new anchor.
        let info=index.get(id);
        if(info?.anchor!=null&&info.anchor!==anchor)info=null;
        if(info?.error&&!manual&&info.wait>0){
          errors.push(info.error);next.set(id,{...info,wait:info.wait-1});continue;
        }
        if(info&&!info.error&&found[kind]&&rank(info,found[kind])<=0){next.set(id,info);continue;}
        try{
          let item=info&&best[kind]?.id===id?best[kind]:null;
          if(!item){
            if(file.readError)throw file.readError;
            if(!file.size)throw Error('Файл ещё пуст');
            const cutoff=kind==='wagons'?found.wagons?.time:undefined;
            const parsed=await read(kind,file,undefined,cutoff);
            if(parsed.data?.olderThanCutoff!=null&&parsed.data.olderThanCutoff<cutoff){
              next.set(id,{time:parsed.data.olderThanCutoff,modified:file.lastModified});
              continue;
            }
            item={...parsed,id,name:file.name,modified:file.lastModified};
            if(kind==='wagons'){
              item.time=reportTime(null,item.data);
              if(item.time==null){item.time=reportTime(ref,item.data);item.anchor=anchor;}
              if(item.time==null)throw Error('Не удалось определить время отчёта');
            }
          }
          if(!found[kind]||rank(item,found[kind])>0)found[kind]=item;
          next.set(id,{anchor:item.anchor,time:item.time,modified:item.modified,data:{dates:item.data.dates}});
        }catch(e){
          if(e.name==='NotAllowedError'||e.name==='SecurityError')throw e;
          const error={name:file.name,modified:file.lastModified,message:e.message,kind};
          errors.push(error);
          // Retry next poll, then back off to at most eight polls. A changed
          // file or a manual scan always bypasses the delay.
          const attempts=Math.min(4,(info?.attempts||0)+1);
          next.set(id,{anchor,error,attempts,wait:file.size?2**(attempts-1)-1:0});
        }
      }
    }
    if(!active())return null;
    index=next;best=found;
    return {...found,errors};
  };
}

// A saved read handle is a reference, not a permission grant. Check the
// current grant on launch and request renewal only from a user click.
export async function folderSetting(value){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('wagon-planner-folder-v1',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('settings');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('settings',value===undefined?'readonly':'readwrite');
      const store=tx.objectStore('settings');
      const op=value===undefined?store.get('folder'):value===null?store.delete('folder'):store.put(value,'folder');
      tx.oncomplete=()=>resolve(op.result);
      tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close();}
}
