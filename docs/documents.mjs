import {readOrders,readWagons} from './importers.mjs?v=22';
// Completed positions remain tied to the exact dispatch file.
async function fileFingerprint(buffer) {
  try {return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');}
  catch {return null;}
}

export function documentReader(pdf){
  return async function readDocument(kind,file,progress,cutoff){
    if(file.size>30*1024*1024)throw Error('Размер файла превышает 30 МБ.');
    const buffer=await file.arrayBuffer();
    if(kind==='orders')return {data:await readOrders(buffer,file.name),fingerprint:await fileFingerprint(buffer)};
    return {data:await readWagons(buffer,pdf,progress,cutoff)};
  };
}
