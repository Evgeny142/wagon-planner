import {makePlan} from './planner.mjs?v=11';

// Coalesce rapid clicks. At most one active request and one latest snapshot.
export function calculator(create){
  let worker=null,busy=null,next=null,disabled=false;
  function finish(data){
    const job=busy;
    busy=null;
    if(data.error)job.reject(new Error(data.error));
    else job.resolve(data.result);
    if(next){const pending=next;next=null;start(pending);}
  }
  function fallback(){
    disabled=true;
    worker?.terminate();worker=null;
    const job=busy;
    setTimeout(()=>{
      if(job!==busy)return;
      try{finish({result:makePlan(...job.args)});}
      catch(e){finish({error:e.message});}
    },0);
  }
  function start(job){
    busy=job;
    if(disabled)return fallback();
    try{
      if(!worker){
        worker=create();
        worker.onmessage=e=>finish(e.data);
        worker.onerror=e=>{e.preventDefault();fallback();};
        worker.onmessageerror=fallback;
      }
      worker.postMessage(job.args);
    }catch{fallback();}
  }
  return args=>new Promise((resolve,reject)=>{
    const job={args,resolve,reject};
    if(!busy)start(job);
    else {next?.resolve(null);next=job;}
  });
}
