import {folderFiles,folderCatalog,folderSetting,newerOrder,newerReport} from './folder.mjs?v=20';
import {freshness} from './timing.mjs?v=20';

export function folderController({$,readDocument,importFile,getState,startPlan}){
  // The folder is read-only. Only a user gesture can open the picker or renew
  // permission. No timer should ever prompt or interrupt an operator's edits.
  const nativeFolders=typeof window.showDirectoryPicker==='function';
  let directory=null,auto=true,access=false,scanning=false,generation=0;
  let catalog=folderCatalog(readDocument),pending=null,declined='',lastCheck=0;
  let memoryOnly=false,initializing=true;
  function folderControls(){
    const {dispatch,report,loading}=getState();
    $('chooseFolder').disabled=loading;
    const connected=!!directory;
    $('folderLabel').textContent=connected?(!access?'Доступ к папке':auto?'Авто · 30 с':'Папка · пауза'):
      nativeFolders?(dispatch?'Папка':'Подключить папку'):'Выбрать папку';
    $('chooseFolder').title=connected?'Рабочая папка «'+directory.name+'» · настройки':'Выбрать папку с разнарядкой и PDF';
    $('scanFolder').hidden=!connected;
    $('scanFolder').textContent=scanning?'Проверяю…':access?'Обновить':'Разрешить';
    $('scanFolder').disabled=scanning||loading;
    $('acceptDispatch').disabled=$('keepDispatch').disabled=scanning||loading;
    $('folderName').textContent=directory?.name||'';
    $('lastScan').textContent=(lastCheck?'Последняя проверка в '+new Date(lastCheck).toLocaleTimeString('ru-RU'):'Папка ещё не проверена')+
      (memoryOnly?' · доступ только до закрытия страницы':'');
    $('autoScan').checked=auto;
    if(dispatch&&connected)$('reportAction').textContent='PDF вручную';
    else if(dispatch)$('reportAction').textContent=report?'Обновить отчёт':'Загрузить отчёт';
  }
  function folderNotice(text='',offer=null){
    pending=offer;
    $('onceFolder').hidden=true;
    $('folderNotice').hidden=!text;
    $('folderMessage').textContent=text;
    $('acceptDispatch').hidden=$('keepDispatch').hidden=!offer;
  }
  function resetFolder(handle){
    generation++;
    directory=handle;access=!!handle;lastCheck=0;declined='';scanning=false;memoryOnly=false;
    catalog=folderCatalog(readDocument);
    $('folderLog').textContent='';
    folderNotice();folderControls();
  }
  async function rememberFolder(){
    try{await folderSetting(directory?{directory,auto}:null);memoryOnly=false;}
    catch{memoryOnly=true;}
    folderControls();
  }
  async function disconnectFolder(){
    resetFolder(null);
    await rememberFolder();
  }
  function pauseForManual(){
    generation++;scanning=false;folderNotice();
    if(directory&&auto){
      auto=false;
      rememberFolder();
      folderNotice('Автообновление приостановлено после ручного выбора файла. Включить его можно в настройках папки.');
    }
    folderControls();
  }
  function newDispatch(item){
    const {dispatch,dispatchFingerprint,files}=getState();
    return newerOrder(item,dispatch,dispatchFingerprint,files.orderModified);
  }
  function blocked(){
    return getState().loading||$('workspace').getAttribute('aria-busy')==='true'||
      document.activeElement?.matches('.ownerInput,.extra input,.match-select')||!!document.querySelector('dialog[open]');
  }
  async function applyDocuments(pair,decision=''){
    const orders=pair.orders,idleReport=pair.wagons;
    const orderId=orders?.fingerprint||orders?.id;
    const fresh=newDispatch(orders);
    const offer=getState().dispatch&&fresh&&orderId!==declined&&decision!=='accept';
    const changed=fresh&&(!getState().dispatch||decision==='accept');
    if(changed&&!await importFile('orders',orders,orders))return;
    const active=getState();
    if(active.dispatch&&newerReport(idleReport,active.dispatch,active.report)){
      if(!await importFile('wagons',idleReport,idleReport))return;
    }else if(changed&&active.report&&!freshness(active.dispatch,active.report)){
      if(!await startPlan())return;
    }
    const {dispatch,report}=getState();
    const errors=pair.errors;
    $('folderLog').textContent=errors.slice(0,5).map(x=>x.name+' — '+x.message).join('\n');
    const recent=errors.find(x=>!pair[x.kind]||x.modified>=pair[x.kind].modified);
    if(offer){
      const date=orders.data.dates?.[0]||'';
      folderNotice('Новая разнарядка «'+orders.name+'» '+date+'. При переходе текущий выбор и сопоставления сбросятся.',pair);
    }else if(recent)folderNotice('Не удалось прочитать «'+recent.name+'». '+recent.message+' Используются последние доступные данные.');
    else if(!dispatch)folderNotice('В папке пока нет разнарядки. Сохраните в неё файл ODS, XLSX или XLSM.');
    else if(!report)folderNotice('Разнарядка загружена. В папке пока нет подходящего PDF.');
    else if(!orders&&!idleReport)folderNotice('В папке нет документов для обновления. Текущие данные сохранены.');
    else if(!directory)folderNotice('Папка проверена разово. Для следующего обновления выберите её снова.');
    else folderNotice();
  }
  async function checkFolder(manual=false,once=null){
    if(scanning||(!directory&&!once)||getState().loading||(!manual&&(!auto||!access||document.hidden||blocked())))return;
    const ticket=generation,active=()=>ticket===generation;
    scanning=true;folderControls();
    try{
      if(!once){
        const mode={mode:'read'};
        const allowed=manual?await directory.requestPermission(mode):await directory.queryPermission(mode);
        if(!active())return;
        access=allowed==='granted';
        if(!access){folderNotice('Для проверки папки нажмите «Разрешить».');return;}
      }
      const items=once||await folderFiles(directory);
      if(!active())return;
      if(!getState().dispatch)folderNotice('Ищу разнарядку и отчёт в папке…');
      const pair=await catalog(items,getState().dispatch,active,manual);
      if(!active()||!pair)return;
      if(blocked()){
        if(manual)folderNotice('Завершите текущую правку и нажмите «Обновить».');
        return;
      }
      lastCheck=Date.now();
      await applyDocuments(pair);
    }catch(e){
      if(!active())return;
      if(e.name==='NotAllowedError'||e.name==='SecurityError')access=false;
      folderNotice(access?'Папка недоступна. Проверьте её расположение или выберите другую папку.':'Нет доступа к папке. Разрешите чтение или выберите папку заново.');
    }finally{if(active()){scanning=false;folderControls();}}
  }
  function oneOff(){
    if('webkitdirectory' in $('folderInput'))$('folderInput').click();
    else folderNotice('Этот браузер не поддерживает выбор папки. Используйте ручную загрузку файлов.');
  }
  async function chooseFolder(){
    if(!nativeFolders)return oneOff();
    try{
      const handle=await window.showDirectoryPicker({id:'wagon-planner',mode:'read'});
      auto=true;resetFolder(handle);
      await rememberFolder();
      await checkFolder();
    }catch(e){
      if(e.name!=='AbortError'){
        folderNotice('Браузер запретил подключение папки. Можно загрузить документы вручную.');
        $('onceFolder').hidden=!('webkitdirectory' in $('folderInput'));
      }
    }
  }
  $('onceFolder').onclick=oneOff;
  $('folderInput').addEventListener('change',async e=>{
    const items=Array.from(e.target.files).filter(f=>!f.webkitRelativePath||f.webkitRelativePath.split('/').length===2);
    e.target.value='';
    if(directory)await disconnectFolder();
    else resetFolder(null);
    await checkFolder(true,items);
  });
  $('chooseFolder').onclick=()=>directory?$('folderDialog').showModal():chooseFolder();
  $('closeFolder').onclick=()=>$('folderDialog').close();
  $('replaceFolder').onclick=()=>{$('folderDialog').close();chooseFolder();};
  $('disconnectFolder').onclick=()=>{$('folderDialog').close();disconnectFolder();};
  $('scanFolder').onclick=()=>checkFolder(true);
  $('autoScan').onchange=()=>{
    auto=$('autoScan').checked;
    if(!auto){generation++;scanning=false;}
    folderControls();rememberFolder();
  };
  $('folderDialog').addEventListener('close',()=>{if(auto&&access&&Date.now()-lastCheck>=30000)checkFolder();});
  async function decide(accept){
    if(!pending||scanning||blocked())return;
    const pair=pending,ticket=generation;
    if(!accept)declined=pair.orders.fingerprint||pair.orders.id;
    scanning=true;folderNotice();folderControls();
    try{await applyDocuments(pair,accept?'accept':'');}
    finally{if(ticket===generation){scanning=false;folderControls();}}
  }
  $('acceptDispatch').onclick=()=>decide(true);
  $('keepDispatch').onclick=()=>decide(false);
  async function restoreFolder(){
    if(!nativeFolders){
      $('firstHint').textContent='Выберите папку с выгрузками или загрузите файлы вручную.';
      $('folderIntro').textContent='В этом браузере папку можно проверить разово. Для автообновления нужен доступ к папке в Chrome или Edge.';
      if(!('webkitdirectory' in $('folderInput'))){
        $('firstHint').textContent='Выберите разнарядку и отчёт вручную.';
        $('folderIntro').hidden=$('chooseFolder').hidden=true;
      }
      folderControls();return;
    }
    const ticket=generation;
    try{
      const saved=await folderSetting();
      if(!saved?.directory||ticket!==generation)return;
      const grant=await saved.directory.queryPermission({mode:'read'});
      if(ticket!==generation)return;
      auto=saved.auto!==false;resetFolder(saved.directory);
      access=grant==='granted';folderControls();
      if(!access)folderNotice('Подтвердите чтение папки «'+directory.name+'» кнопкой «Разрешить».');
      else if(auto)await checkFolder();
    }catch{folderControls();}
  }
  const startFolders=()=>restoreFolder().finally(()=>{initializing=false;});
  setInterval(()=>{if(!initializing)checkFolder();},30000);
  document.addEventListener('visibilitychange',()=>{
    if(!initializing&&!document.hidden&&Date.now()-lastCheck>=30000)checkFolder();
  });
  return {folderControls,pauseForManual,disconnectFolder,startFolders};
}
