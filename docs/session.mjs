// Parsed data is limited to this tab. The imported files themselves are not stored.
const sessionKey='wagon-planner:work:v12:'+location.pathname;
export function storeWork(snapshot){
  try{
    sessionStorage.setItem(sessionKey,JSON.stringify(snapshot));
    return true;
  }catch{
    // A failed setItem is atomic. Leave the last restorable snapshot alone.
    return false;
  }
}
export function forgetWork(){
  try{sessionStorage.removeItem(sessionKey);}catch{}
}
export function readWork(){
  try{
    const s=JSON.parse(sessionStorage.getItem(sessionKey)||'null');
    if(!Array.isArray(s?.dispatch?.orders)||!s.dispatch.orders.length)return null;
    if(s.planStarted&&!Array.isArray(s.report?.wagons))return null;
    return s;
  }catch{return null;}
}
export function historyOf(plan){
  if(!plan)return {};
  const {members,matches,pendingGroups,progress,retired}=plan;
  return {members,matches,pendingGroups,progress,retired};
}
