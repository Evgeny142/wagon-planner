import {makePlan} from './planner.mjs?v=21';
self.onmessage=({data})=>{
  try{self.postMessage({result:makePlan(...data)});}
  catch(e){self.postMessage({error:e.message||'Ошибка расчёта.'});}
};
