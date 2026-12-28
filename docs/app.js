import * as pdf from './vendor/pdf.mjs';
import {readOrders,readWagons,ownerKey,outstayAllowed} from './importers.mjs?v=17';
import {reportGroupMembers,priorGroups,formatGroupDirection,matchedDestination} from './groups.mjs?v=17';
import {reportTime,freshness} from './timing.mjs?v=17';
import {folderFiles,folderCatalog,folderSetting,newerOrder,newerReport} from './folder.mjs?v=17';
import {calculator} from './background.mjs?v=17';
import {storeWork,forgetWork,readWork,historyOf} from './session.mjs?v=17';
const calculate=calculator(()=>new Worker(new URL('./worker.mjs?v=17',import.meta.url),{type:'module'}));
pdf.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = n => n == null ? '—' : new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(n)+'%';
const stateLabels = {complete:'Собран',possible:'Можно собрать',partial:'Частично',short:'Нет подходящих свободных вагонов',review:'Требуется сверка'};
let dispatch=null, report=null, result=null, selected=new Set(), mappings={}, reviewed={}, holds=new Set(), completed=new Set(), dispatchFingerprint=null, revision=0;
let planStarted=false,loading=false,restoring=null,refreshFrom=null,confirmedCounts={};
let stored=true,oldReport=false,restored=false;
const openDetails=new Set(),openPaths=new Map();
let files={orders:'',wagons:''};
const completionKey='wagon-planner:completed:v1';
const activeOrders=()=>dispatch?.orders.filter(o=>!completed.has(o.id))||[];

// Completed positions remain tied to the exact dispatch file.
async function fileFingerprint(buffer) {
  try {return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');}
  catch {return null;}
}
function loadCompleted(data,fingerprint) {
  if(fingerprint&&fingerprint===dispatchFingerprint)return new Set(data.orders.filter(o=>completed.has(o.id)).map(o=>o.id));
  if(fingerprint)try {
    const saved=JSON.parse(sessionStorage.getItem(completionKey)||'null');
    if(saved?.fingerprint===fingerprint&&Array.isArray(saved.positions))
      return new Set(saved.positions.filter(i=>Number.isSafeInteger(i)&&i>=0&&i<data.orders.length).map(i=>data.orders[i].id));
  }catch{}
  return new Set();
}
function saveCompleted() {
  if(!dispatchFingerprint||!dispatch)return;
  try {sessionStorage.setItem(completionKey,JSON.stringify({fingerprint:dispatchFingerprint,positions:dispatch.orders.flatMap((o,i)=>completed.has(o.id)?[i]:[])}));}catch{}
}

function notify(message, error=false) {
  $('alert').hidden=!message;
  $('alert').textContent=message;
  $('alert').className=error?'error':'';
}
async function readDocument(kind,file,progress){
  if(file.size>30*1024*1024)throw Error('Размер файла превышает 30 МБ.');
  const buffer=await file.arrayBuffer();
  if(kind==='orders')return {data:await readOrders(buffer,file.name),fingerprint:await fileFingerprint(buffer)};
  return {data:await readWagons(buffer,pdf,progress)};
}
async function importFile(kind,file,parsed=null) {
  if(!file||loading)return;
  loading=true;
  if(!parsed)pauseForManual();
  $('ordersInput').disabled=$('reportInput').disabled=true;
  // Loading a PDF after a dispatch is ready is the user's normal signal to
  // start. A preloaded PDF must never trigger the first calculation of a new dispatch.
  const readyDispatch=kind==='wagons'&&dispatch&&!planStarted&&!selected.size?dispatch:null;
  const input=kind==='orders'?$('ordersInput'):$('reportInput');
  const rollback=parsed&&kind==='wagons'&&dispatch?
    {report,result,mappings,previousFile:files.wagons,oldReport,restored,confirmedCounts,
      planStarted,restoring,refreshFrom,holds:new Set(holds)}:null;
  input.disabled=true;
  if(!parsed)notify('Обрабатываю документ…');
  try {
    const {data,fingerprint}=parsed||await readDocument(kind,file,(n,total)=>notify('Читаю PDF: страница '+n+' из '+total+'…'));
    const previous=kind==='wagons'?result:null;
    if (kind==='orders') {
      files.orderModified=file.lastModified??file.modified;
      completed=loadCompleted(data,fingerprint);
      dispatchFingerprint=fingerprint;
      dispatch=data;
      confirmedCounts={};restoring=null;refreshFrom=null;restored=false;
      planStarted=false;
      result=null;
      page='orders';paneOpen=false;ownerDrafts.clear();$('tableWrap').scrollTop=0;selected.clear(); mappings={}; reviewed={}; holds.clear();openDetails.clear();openPaths.clear();
      saveCompleted();
    } else {
      const before=reportTime(dispatch,report),after=reportTime(dispatch,data);
      const older=before!=null&&after!=null&&after<before;
      if(older&&parsed)return false;
      if(older&&!window.confirm('Новый PDF старше текущего.\nСейчас — '+report.stamp+'\nВыбран — '+data.stamp+'\nЗагрузить более ранний отчёт?')){
        notify('Сохранён текущий отчёт.');return;
      }
      oldReport=older;restored=false;confirmedCounts={};
      if(report){
        const members=reportGroupMembers(data);
        const oldMembers=previous?.members||reportGroupMembers(report);
        const carried={};
        for(const [id,old] of priorGroups(oldMembers,members))
          if(Object.hasOwn(mappings,old))carried[id]=mappings[old];
        mappings=carried;
      }
      report=data;
      if(readyDispatch&&dispatch===readyDispatch&&!selected.size)planStarted=true;
    }
    files[kind]=file.name;
    $(kind==='orders'?'ordersFile':'reportFile').textContent=file.name;
    syncFiles();notify('');
    if(previous)refreshFrom=previous;
    await recalc(rollback);
    return true;
  } catch(e) {
    notify(e.message+' Последние успешно загруженные данные сохраняются.',true);
  } finally {loading=false;$('ordersInput').disabled=$('reportInput').disabled=false;input.value='';folderControls();}
}
async function recalc(rollback=null) {
  const previous=refreshFrom;
  const seq=++revision;
  if (!dispatch) return;
  if(!planStarted||!report){
    result=null;
    $('workspace').setAttribute('aria-busy','false');
    render();
    return;
  }
  $('workspace').setAttribute('aria-busy','true');
  try {
    const payload={dispatch, report, selected:[...selected], mappings, reviewed, holds:[...holds], completed:[...completed], previous:restoring||historyOf(result)};
    await new Promise(resolve=>setTimeout(resolve,0));
    if(seq!==revision)return;
    const next=await calculate([payload.dispatch,payload.report,payload.selected,payload.mappings,payload.reviewed,payload.holds,payload.completed,payload.previous,confirmedCounts]);
    if (seq!==revision||!next) return;
    if (previous) {
      const completed=new Set(previous.rows.filter(r=>r.state==='complete').map(r=>r.id));
      for (const r of next.rows) {
        if (completed.has(r.id)&&r.state!=='complete') holds.add(r.id);
      }
      if ([...holds].some(id=>!payload.holds.includes(id))) {
        await recalc(rollback);
        return;
      }
    }
    result=next;restoring=null;refreshFrom=null;confirmedCounts={};
    render();
  } catch(e) {
    if(seq===revision){
      if(rollback){
        ({report,result,mappings,oldReport,restored,confirmedCounts,planStarted,restoring,refreshFrom,holds}=rollback);
        files.wagons=rollback.previousFile;
        $('reportFile').textContent=files.wagons;
        syncFiles();render();
        throw e;
      }
      restoring=restoring||historyOf(result);
      planStarted=false;result=null;selected.clear();openDetails.clear();notify(e.message,true);render();
    }
  } finally {if(seq===revision)$('workspace').setAttribute('aria-busy','false');}
}
let page='orders',orderFilter='all',paneOpen=false;
const ownerDrafts=new Map();
const tabs=['orders','review','completed'];
function switchPage(next){
  page=next;
  for(const name of tabs)$(name+'Tab').setAttribute('aria-pressed',String(name===page));
  $('ordersPanel').hidden=page!=='orders';
  $('reviewArea').hidden=page!=='review';
  $('completedBox').hidden=page!=='completed';
  $('actions').hidden=page!=='orders';
}
function syncFiles(){
  for(const [what,label] of [['orders','Разнарядка'],['report','Отчёт']]){
    const name=files[what==='orders'?'orders':'wagons'];
    const control=$(what+'Upload'),isReport=what==='report';
    control.classList.toggle('loaded',!!name);
    control.title=name?name+' — выбрать другой файл':label;
    $(what+'Action').textContent=dispatch?(isReport?(name?'Обновить отчёт':'Загрузить отчёт'):'Разнарядка'):(name?'Заменить':'Выбрать файл');
    $(what+'Input').setAttribute('aria-label',(name?'Заменить файл — ':'Загрузить файл — ')+label+(name?' · '+name:''));
  }
  if(dispatch&&!$('fileBar').contains($('imports')))$('fileBar').append($('imports'),$('folderBar'));
  folderControls();
  if(!dispatch&&report)$('firstHint').textContent='Отчёт загружен. Выберите разнарядку и уберите выполненные заявки перед расчётом.';
}
// Bring the top of a newly expanded breakdown into view even on the last row.
function reveal(id){
  const row=rowFor(id),detail=row?.nextElementSibling;
  if(!detail?.classList.contains('inline'))return;
  const wrap=$('tableWrap'),box=wrap.getBoundingClientRect();
  const top=row.getBoundingClientRect().top-box.top-$('orders').tHead.offsetHeight;
  const below=detail.getBoundingClientRect().bottom-box.bottom;
  if(top<0||below>0)wrap.scrollTop+=Math.min(top,Math.max(0,below));
}
function toggle(id,checked){
  if(completed.has(id))return;
  if(checked)selected.add(id);
  else selected.delete(id);
  renderSelection();
  recalc();
}
// Filtering changes the visible rows only. Hidden selections stay in makePlan.
function visibleIds(){
  return [...$('orderRows').querySelectorAll('tr.order')].map(tr=>tr.dataset.id);
}
function renderSelection(){
  const ids=visibleIds(),count=ids.length;
  const marked=ids.filter(id=>selected.has(id)).length;
  const hidden=selected.size-marked;
  $('selectionActions').hidden=!selected.size;
  $('selectionText').textContent='Выбрано '+selected.size+(hidden?' (скрыто '+hidden+')':'');
  $('removeCompleted').disabled=!marked;
  $('removeCompleted').title='Убрать только отмеченные наряды, видимые в таблице';
  $('clear').title='Снять выбор со всех нарядов, включая скрытые фильтром';
  syncPane();
  $('startCalculation').hidden=planStarted||!report;
  $('startCalculation').disabled=!!selected.size||!count;
  $('selectAll').disabled=!count;
  $('selectAll').checked=count>0&&marked===count;
  $('selectAll').indeterminate=marked>0&&marked<count;
}
// The panel follows the entire selection, even across filters and tabs.
function syncPane(){
  if(!selected.size)paneOpen=false;
  $('selectionPane').hidden=!paneOpen;
  $('selectionText').setAttribute('aria-expanded',String(paneOpen));
  $('selectionText').title=paneOpen?'Скрыть панель выбранных нарядов':'Показать выбранные наряды рядом с таблицей';
}
function renderPane(byId){
  if(!paneOpen)return;
  const list=$('paneRows'),offset=list.scrollTop;
  const orders=activeOrders().filter(o=>selected.has(o.id));
  $('paneCount').textContent=orders.length;
  let picked=0;
  list.innerHTML=orders.map(o=>{
    const r=byId.get(o.id),dest=matchedDestination(o,result?.resolved);
    const title=dest+' · '+o.fraction;
    const desc=orderRef(o);
    picked+=r?.wagons.length??0;
    const stats=r?'<span class="pane-stats"><span>Собрано <b>'+r.assigned+'/'+o.quantity+'</b></span>'+
      '<span>Подобрано <b>'+(r.state==='review'?'—':r.wagons.length)+'</b></span>'+
      '<span>Дефицит <b class="'+(r.deficit>0?'deficit':'')+'">'+(r.deficit??'—')+'</b></span></span>':'';
    return '<button type="button" class="pane-order '+(r?.state||'')+'" data-id="'+esc(o.id)+'" title="Открыть наряд · '+esc(title+' · '+desc)+'">'+
      '<span class="pane-top"><strong>'+esc(title)+'</strong>'+(r?statusBadge(r):'<b>'+o.quantity+' ваг.</b>')+'</span>'+
      '<span class="pane-ref">'+esc(desc)+'</span>'+stats+'</button>';
  }).join('');
  list.scrollTop=offset;
  $('paneTotal').innerHTML=result?'Подобрано <b>'+picked+' ваг.</b>':'Для исключения из расчёта';
}
function setPane(open){
  paneOpen=open;
  syncPane();
  if(paneOpen)renderPane(new Map((result?.rows||[]).map(r=>[r.id,r])));
  saveSession();
}
function showOrder(id){
  if(completed.has(id))return;
  if(!rowFor(id))orderFilter='all';
  openDetails.add(id);
  switchPage('orders');
  render();
  const row=rowFor(id);
  if(!row)return;
  const wrap=$('tableWrap');
  wrap.scrollTop+=row.getBoundingClientRect().top-wrap.getBoundingClientRect().top-$('orders').tHead.offsetHeight;
  row.querySelector('.fold')?.focus({preventScroll:true});
}
function archiveSelected() {
  if(loading||$('workspace').getAttribute('aria-busy')==='true')return;
  const visible=new Set(visibleIds());
  const orders=activeOrders().filter(o=>selected.has(o.id)&&visible.has(o.id));
  if(!orders.length)return;
  if(planStarted&&orders.some(o=>result?.rows.find(x=>x.id===o.id)?.state!=='complete')&&
      !window.confirm('Некоторые выбранные наряды не подтверждены отчётом как полностью собранные. Убрать выбранные наряды ('+orders.length+') как выполненные?'))return;
  for(const o of orders){completed.add(o.id);selected.delete(o.id);openDetails.delete(o.id);}
  saveCompleted();
  renderSelection();
  recalc();
}
function restoreOrder(id) {
  if(!completed.delete(id))return;
  saveCompleted();
  renderSelection();
  recalc();
}
function orderLabel(o){
  const suffix=o.position?o.position.index+' из '+o.position.total:'';
  return [o.order,suffix].filter(Boolean).join(' · ');
}
function requestLabel(o){
  return o.request?'№ '+o.request:'Без номера';
}
function orderRef(o){
  return [requestLabel(o),orderLabel(o)].filter(Boolean).join(' · ');
}
function renderCompleted(){
  const orders=dispatch.orders.filter(o=>completed.has(o.id));
  $('completedCount').textContent=orders.length;
  $('completedRows').innerHTML=orders.map(o=>'<div class="list-row"><div><strong>'+esc(o.destination)+' · '+esc(o.fraction)+'</strong><span class="sub">'+esc(orderRef(o))+' · '+o.quantity+' ваг. · '+esc(o.owners_raw)+'</span></div><button type="button" class="secondary restore-order" data-id="'+esc(o.id)+'">Восстановить</button></div>').join('')||'<p class="blank">Выполненных заявок нет</p>';
}
function ownerCell(o){
  const text=o.complex?(reviewed[o.id]??o.owners).join(' + '):o.owners_raw;
  return '<span class="clip" title="'+esc(o.owners_raw)+'">'+esc(text)+'</span>';
}
function statusBadge(r){
  const label=esc(stateLabels[r.state]);
  const content=r.state==='review'?'Сверить':
    (r.state==='complete'?'<span aria-hidden="true">✓</span>':'')+'<b>'+pct(r.possible_pct)+'</b>';
  return '<span class="state" title="'+label+'">'+content+'<span class="sr-only"> '+label+'</span></span>';
}
function pickCount(r,checked){
  if(r.state==='complete'||r.state==='review')return '—';
  if(checked)return '<b>'+r.proposed+'</b>';
  return r.proposed?'<span class="estimate" title="Прогноз до выбора наряда">до '+r.proposed+'</span>':'0';
}
function render(){
  const calculated=planStarted&&!!result;
  const scroll=$('tableWrap'),offset=scroll.scrollTop,left=scroll.scrollLeft;
  const focus=document.activeElement,wasFocused=focus?.matches('#orderRows input[type=checkbox]')?focus.dataset.id:null;
  $('empty').hidden=true;$('workspace').hidden=false;$('forget').hidden=false;
  const audit=report?.audit;
  $('metrics').title=audit?'Страниц '+audit.pages+' · строк '+audit.counts.reduce((a,b)=>a+b,0)+' · повторов '+audit.duplicates+
    (audit.total==null?' · контрольный итог в PDF не указан':' · всего по PDF '+audit.total):'';
  const dates=dispatch.dates.join(' · ');
  $('subtitle').innerHTML=(dates?'<span class="dates">'+esc(dates)+'</span>':'')+(report?'<span class="stamp">'+esc(report.stamp)+'</span>':'');
  const outstay=calculated&&result.outstay_count?
    '<span title="'+(dispatch.outstay_allowed?'Подбор разрешён при совпадении собственника и остальных условий':'Нет разрешения в разнарядке')+'"><b>'+result.outstay_count+'</b> ПВ в отстое'+(dispatch.outstay_allowed?'':' · исключены')+'</span>':'';
  $('metrics').innerHTML=calculated?'<span><b>'+result.report_count+'</b> вагонов в отчёте</span><span><b>'+result.empty_count+'</b> порожних ПВ</span>'+outstay:'';
  $('preparationHint').hidden=calculated;
  $('preparationHint').textContent='Отметьте и уберите выполненные наряды. '+(report?'Затем нажмите «Рассчитать».':'Затем загрузите PDF-отчёт для расчёта.');
  $('quantityHead').textContent=calculated?'Собрано / план':'Нужно';
  for(const id of ['availableHead','pickedHead','deficitHead','possibleHead','orderFilters'])$(id).hidden=!calculated;
  if(!calculated)orderFilter='all';
  for(const button of $('orderFilters').children)button.setAttribute('aria-pressed',String(button.dataset.filter===orderFilter));
  $('orders').className=calculated?'':'preparation';
  $('showNotes').hidden=!dispatch.notes.length;
  $('notesCount').textContent=dispatch.notes.length;
  $('notesArea').innerHTML='<ul>'+dispatch.notes.map(n=>'<li>'+esc(n)+'</li>').join('')+'</ul><p class="hint">Неоднозначные ограничения и согласования сверьте вручную.</p>';
  const orders=activeOrders();
  $('ordersCount').textContent=orders.length;
  const byId=new Map((result?.rows||[]).map(r=>[r.id,r]));
  const visible=orders.filter(o=>orderFilter==='all'||(orderFilter==='selected'?selected.has(o.id):byId.get(o.id)?.state===orderFilter));
  const empty=!orders.length?'Все наряды убраны. Восстановить их можно в разделе «Выполненные».':
    orderFilter==='selected'?'Нет выбранных нарядов. Откройте «Все» и отметьте нужные строки.':'По этому фильтру нарядов нет.';
  $('orderRows').innerHTML=visible.map(o=>{
    const r=calculated?byId.get(o.id):null,checked=selected.has(o.id);
    const id=esc(o.id),dest=r?matchedDestination(o,result.resolved):o.destination;
    const sub=[o.railway,o.load_date].filter(Boolean).join(' · '),badges=timingBadges(o,r);
    const label=esc(dest+' · '+orderRef(o));
    const expanded=openDetails.has(o.id);
    const fold='<button type="button" class="fold" aria-label="'+(expanded?'Свернуть':'Развернуть')+' наряд · '+label+'" aria-expanded="'+expanded+'" data-id="'+id+'" title="'+(expanded?'Свернуть':'Посмотреть наряд')+'"></button>';
    const status=r?statusBadge(r):'';
    const surplus=r?.surplus?'<span class="surplus">Сверх плана +'+r.surplus+'</span>':'';
    const warning=r&&r.state!=='review'&&r.notices.length>Number(!!r.surplus)?'<span class="flag" title="'+esc([...r.issues,...r.notices].join(' · '))+'" aria-label="Есть замечания">!</span>':'';
    return '<tr class="order '+(r?.state||'')+(checked?' selected':'')+'" data-id="'+id+'">'+
      '<td class="check"><input aria-label="Выбрать '+label+'" type="checkbox" data-id="'+id+'" '+(checked?'checked':'')+'></td>'+
      '<td><div class="pair"><span>'+esc(o.request||'Без номера')+'</span><span class="minor" title="'+esc(orderLabel(o))+'">'+esc(orderLabel(o))+'</span></div></td>'+
      '<td><div class="pair"><strong title="'+esc(dest)+'">'+esc(dest)+'</strong>'+(badges||'<span class="minor" title="'+esc(sub)+'">'+esc(sub)+'</span>')+'</div></td>'+
      '<td>'+esc(o.fraction)+'</td><td>'+ownerCell(o)+'</td>'+
      '<td class="numeric quantity"><span class="mobile-label">'+(r?'Собрано':'Нужно')+' </span>'+(r?'<b>'+r.assigned+'</b><span class="plan"> / '+o.quantity+'</span>':o.quantity)+surplus+(r?'':fold)+'</td>'+
      (r?'<td class="numeric free"><span class="mobile-label">Доступно </span>'+(r.state==='complete'?'—':r.available)+'</td>'+
      '<td class="numeric proposal"><span class="mobile-label">Подобрано </span>'+pickCount(r,checked)+'</td>'+
      '<td class="numeric shortage"><span class="mobile-label">Дефицит </span>'+(r.deficit??'—')+'</td>'+
      '<td><div class="statusline">'+status+warning+
      fold+'</div></td>':'')+'</tr>'+
      (expanded?'<tr class="inline"><td colspan="'+(r?10:6)+'">'+detail(o,r,checked)+'</td></tr>':'');
  }).join('')||'<tr><td class="blank" colspan="'+(calculated?10:6)+'">'+empty+'</td></tr>';
  renderSelection();renderPane(byId);renderCompleted();renderReviews();switchPage(page);
  scroll.scrollTop=offset;scroll.scrollLeft=left;
  saveSession();
  const messages=[restored?'Работа восстановлена в этой вкладке. Проверьте время отчёта.':'',
    oldReport?'Открыт более ранний PDF.':'',report?freshness(dispatch,report):'',...(report?.warnings||[]),
    stored?'':'Сохранение в этой вкладке недоступно. После обновления потребуется загрузить файлы заново.'].filter(Boolean);
  $('dataNotice').hidden=!messages.length;$('dataNotice').textContent=messages.join(' ');
  if(wasFocused)rowFor(wasFocused)?.querySelector('input')?.focus({preventScroll:true});
}
function timingBadges(o,r){
  const t=o.timing;
  if(!t?.queue&&!t?.strictLabel)return '';
  const status=r?.dateStatus||'';
  const suffix={early:' · заранее',last:' · последний день',late:' · срок прошёл',unknown:' · проверить'}[status]||'';
  const date=t.strictLabel?'<span class="deadline '+status+'">'+esc(t.strictLabel+suffix)+'</span>':'';
  const queue=t.queue?'<span class="queue">'+esc(t.queueLabel)+'</span>':'';
  return '<span class="timing" title="'+esc([o.note,o.load_date].filter(Boolean).join(' · '))+'">'+queue+date+'</span>';
}
function rowFor(id){return [...$('orderRows').querySelectorAll('tr.order')].find(row=>row.dataset.id===id);}
function extraForm(id,review){
  const fields=review.fields.map(f=>'<label>'+esc(f.label)+'<input type="number" step="1" min="0" max="'+f.max+'" required></label>').join('');
  return '<form class="review-row extra" data-id="'+esc(id)+'"><span>Уже добавлено сверх '+review.prepared+' · всего '+review.required+'</span>'+fields+
    '<button type="submit" class="secondary">Подтвердить количества</button></form>';
}
function detail(o,r,checked){
  const meta=[orderLabel(o),o.railway,o.load_date,o.owners_raw,o.note].filter(Boolean);
  if(!r)return '<section class="detail">'+[...meta,o.kind,o.consignee].filter(Boolean).map(esc).join(' · ')+'</section>';
  const picked=new Set(checked?r.wagons.map(w=>w.number):r.forecast),groups=new Map();
  const mark=checked?'<span class="picked">✓ В подборке</span>':'<span class="estimate">В прогнозе</span>';
  for(const w of r.matching){
    const k=w.station+' · '+w.path;
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(w);
  }
  const parts=[...groups].sort((a,b)=>b[1][0].hours-a[1][0].hours).map(([k,ws])=>{
    const pathKey=JSON.stringify([o.id,k]),opened=openPaths.get(pathKey)??false;
    const count=ws.filter(w=>picked.has(w.number)).length;
    const owners=[...new Set(ws.map(w=>w.owner))].join(', ');
    return '<details class="group" data-path="'+esc(pathKey)+'" '+(opened?'open':'')+'><summary><strong>'+esc(k)+'</strong><span class="pathowners">'+esc(owners)+'</span>'+
      '<span>до '+ws[0].hours+' ч</span><span class="pickcount"><b>'+count+'</b> из '+ws.length+(checked?' в подборке':' в прогнозе')+'</span></summary>'+
      '<table class="wagons"><thead><tr><th>Вагон</th><th>Собственник</th><th>Простой, ч</th><th>Состояние</th><th>'+(checked?'Подбор':'Прогноз')+'</th></tr></thead><tbody>'+
      ws.map(w=>'<tr><td>'+esc(w.number)+'</td><td>'+esc(w.owner)+'</td><td>'+w.hours+'</td><td>'+esc(w.cargo)+'</td><td>'+(picked.has(w.number)?mark:'—')+'</td></tr>').join('')+
      '</tbody></table></details>';
  }).join('');
  const additional=r.possible_pct==null?0:Math.max(0,r.possible_pct-r.current_pct);
  const notices=[...r.issues,...r.notices],q=r.innovation;
  const quotaText=q?(q.onlyUniversal||!q.limit?'Инновационные ФГК исключены':'Инновационные ФГК · лимит '+q.limit+' на станцию · назначено '+q.occupied+' · доступно по лимиту для наряда '+q.remaining):'';
  const u=r.universal;
  const universalText=u?'Универсальные ФГК · лимит '+(u.limit??'по наряду')+' · назначено '+u.occupied+' · доступно по лимиту для наряда '+u.remaining:'';
  const capText=r.ownerCaps?.length&&r.state!=='complete'?(checked?'Подбор':'Прогноз')+' / лимит   '+r.ownerCaps.map(x=>x.label+' '+x.picked+'/'+x.limit).join(' · '):'';
  if(result.resolved.some(g=>g.estimated&&g.chosen===o.id))
    meta.push('Группа распределена расчётно. Изменить можно в разделе «Сверка» → «Сопоставленные группы».');
  const checks='<p class="conditions">'+meta.map(esc).join(' · ')+'</p>'+
    [capText,quotaText,universalText].filter(Boolean).map(x=>'<p class="limit">'+esc(x)+'</p>').join('')+
    (notices.length?'<div class="warnings">'+notices.map(i=>'<span>'+esc(i)+'</span>').join('')+
     (result.reviews.some(g=>g.options.some(x=>x.ids.includes(o.id)))?'<button class="subtle to-review" type="button">Сверить группы</button>':'')+'</div>':'')+
    (r.extraReview?extraForm(o.id,r.extraReview):'')+
    (holds.has(o.id)?'<button class="secondary release" data-id="'+esc(o.id)+'">Подтвердить повторный подбор</button>':'')+
    (o.complex?'<div class="review-row"><label>Собственники через +<input class="ownerInput" data-id="'+esc(o.id)+'" value="'+esc(ownerDrafts.get(o.id)??(reviewed[o.id]||o.owners).join(' + '))+'"></label><button class="secondary confirmOwners" data-id="'+esc(o.id)+'">Подтвердить</button></div>':'');
  const summary=checked?'В подборке <b>'+r.wagons.length+'</b>':'Прогноз <b>'+(r.state==='review'?'—':r.proposed)+'</b>';
  return '<section class="detail" aria-label="'+(checked?'Подбор':'Просмотр')+' · '+esc(orderRef(o))+'">'+
    '<div class="summaryline"><span>Собрано <b>'+r.assigned+' / '+o.quantity+'</b></span><span>'+summary+'</span>'+
    '<span>Дефицит <b class="'+(r.deficit>0?'deficit':'')+'">'+(r.deficit??'—')+'</b></span>'+
    '<div class="progress" role="img" aria-label="Собрано '+esc(pct(r.current_pct))+', возможно '+esc(pct(r.possible_pct))+'"><i style="width:'+r.current_pct+'%"></i><i style="width:'+additional+'%"></i></div>'+
    '<b>'+pct(r.possible_pct)+'</b></div>'+checks+
    (parts?'<div class="paths">'+parts+'</div>':r.state==='short'?'<p class="conditions">Нет свободных подходящих вагонов</p>':'')+'</section>';
}
function renderReviews() {
  if(!planStarted||!result){
    $('reviewCount').textContent='0';$('reviewTab').classList.remove('pending');
    $('reviewArea').innerHTML='<p class="blank">Сверка групп доступна после расчёта</p>';return;
  }
  const keepOpen=$('matchedGroups')?.open;
  const renderGroup=g=>{
    const groupName=formatGroupDirection(g.direction);
    const groupOwners=new Set(g.owners.map(ownerKey));
    const choices=g.options.map(x=>{
      const o=dispatch.orders.find(o=>o.id===x.id),current=x.ids.includes(g.chosen);
      const otherOrders=g.options.map(v=>dispatch.orders.find(p=>p.id===v.id)).filter(p=>p&&p.id!==o.id&&p.request===o.request);
      const ownerNames=reviewed[o.id]||o.owners;
      const owners=new Set(ownerNames.map(ownerKey));
      const showOwners=owners.size!==groupOwners.size||[...owners].some(k=>!groupOwners.has(k));
      const terms=[['load_date','Погрузка'],['valid_until','До'],['consignee','Получатель'],['shipment','Отправка'],['note','Условие'],['section','Раздел']]
        .filter(([k])=>o[k]&&otherOrders.some(p=>String(p[k]??'')!==String(o[k])))
        .map(([k,label])=>label+': '+o[k]);
      const label=[
        requestLabel(o),
        !o.request||otherOrders.some(p=>p.order!==o.order)?orderLabel(o):'',
        x.completed?x.quantity+' ваг. · убран':(current?'собрано ':'будет ')+(x.before+x.eligible)+'/'+x.quantity,
        x.redistribute?'перераспределить группы':'',
        x.total>1&&!current?'нарядов '+x.count+'/'+x.total:'',
        showOwners?ownerNames.join(', '):'',
        !x.completed&&x.eligible<g.count?'подходят '+x.eligible+'/'+g.count:'',
        !x.completed&&x.needsReview?'нужна сверка':'',
        ...terms,
      ].filter(Boolean).join(' · ');
      return '<option value="'+esc(x.id)+'" '+(current?'selected':'')+' title="'+esc(label)+'">'+esc(label)+'</option>';
    }).join('');
    const method=g.manual?'Вручную':g.estimated?'Расчётное сопоставление':g.chosen?'Автоматически':'';
    return '<div class="match-row"><div class="match-group-info"><strong>'+esc(groupName)+' · '+esc(g.fraction)+' · '+g.count+' ваг.</strong><span class="sub">'+esc([g.owners.join(', '),method].filter(Boolean).join(' · '))+'</span></div>'+
      '<div class="match-choice"><select class="match-select" data-group="'+esc(g.id)+'" aria-label="Выбрать наряд для '+esc(groupName)+'"><option value="" '+(!g.chosen?'selected':'')+'>'+(g.chosen?'Сопоставить заново автоматически':choices?'Выберите наряд':'Нет подходящего наряда')+'</option>'+choices+
      '<option value="__ignore__" '+(g.chosen==='__ignore__'?'selected':'')+'>Не относится к разнарядке</option></select>'+
      (g.reason?'<span class="match-warning">'+esc(g.reason)+'</span>':'')+'</div></div>';
  };
  // Count each unmatched group once.
  const grouped=new Set(result.reviews.flatMap(g=>g.options.flatMap(x=>x.ids)));
  const checks=result.rows.filter(r=>r.notices.length||r.issues.length&&(!grouped.has(r.id)||r.issues.length>1));
  const count=result.reviews.length+checks.length;
  $('reviewCount').textContent=count;
  $('reviewTab').classList.toggle('pending',count>0);
  $('reviewTab').title='Группы без сопоставления и наряды с замечаниями';
  const reviewOrders=checks.map(r=>{
    const o=dispatch.orders.find(o=>o.id===r.id);
    return '<div class="list-row"><div><strong>'+esc(matchedDestination(o,result.resolved))+' · '+esc(orderRef(o))+'</strong><span class="sub">'+esc([...r.issues,...r.notices].join(' '))+'</span></div>'+
      '<button class="secondary locate" type="button" data-id="'+esc(o.id)+'">К наряду</button></div>';
  }).join('');
  $('reviewArea').innerHTML=(reviewOrders?'<h2 class="section-title">Проверить наряды</h2>'+reviewOrders:'')+
    (result.reviews.length?'<h2 class="section-title">Сопоставить группы</h2>'+result.reviews.map(renderGroup).join(''):'')+
    (!count?'<p class="blank">Нет замечаний для сверки</p>':'')+
    (result.resolved.length?'<details id="matchedGroups" '+(keepOpen?'open':'')+'><summary>Сопоставленные группы <span>'+result.resolved.length+'</span></summary>'+result.resolved.map(renderGroup).join('')+'</details>':'');
}
for(const name of tabs)$(name+'Tab').addEventListener('click',()=>{switchPage(name);saveSession();});
$('showNotes').addEventListener('click',()=>$('notesDialog').showModal());
$('closeNotes').addEventListener('click',()=>$('notesDialog').close());
$('notesDialog').addEventListener('click',e=>{
  if(e.target!==$('notesDialog'))return;
  const r=e.target.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
});
$('reviewArea').addEventListener('click',e=>{
  const btn=e.target.closest('.locate');
  if(btn)showOrder(btn.dataset.id);
});
$('selectionText').addEventListener('click',()=>setPane(!paneOpen));
$('closePane').addEventListener('click',()=>{
  setPane(false);
  if(page==='orders')$('selectionText').focus({preventScroll:true});
});
$('paneRows').addEventListener('click',e=>{
  const btn=e.target.closest('.pane-order');
  if(btn)showOrder(btn.dataset.id);
});
$('ordersInput').addEventListener('change',e=>importFile('orders',e.target.files[0]));
$('reportInput').addEventListener('change',e=>importFile('wagons',e.target.files[0]));
$('orderRows').addEventListener('change',e=>{if(e.target.matches('input[type=checkbox]'))toggle(e.target.dataset.id,e.target.checked);});
$('orderRows').addEventListener('input',e=>{if(e.target.matches('.ownerInput'))ownerDrafts.set(e.target.dataset.id,e.target.value);});
$('orderRows').addEventListener('click',e=>{
  const fold=e.target.closest('.fold');
  if(fold){
    const id=fold.dataset.id;
    if(openDetails.has(id))openDetails.delete(id);
    else openDetails.add(id);
    render();reveal(id);rowFor(id)?.querySelector('.fold')?.focus({preventScroll:true});return;
  }
  if(e.target.closest('input,button'))return;
  const row=e.target.closest('tr.order');
  if(row)toggle(row.dataset.id,!selected.has(row.dataset.id));
});
$('completedRows').addEventListener('click',e=>{const button=e.target.closest('.restore-order');if(button)restoreOrder(button.dataset.id);});
$('orderFilters').addEventListener('click',e=>{
  const button=e.target.closest('button[data-filter]');
  if(!button||button.dataset.filter===orderFilter)return;
  orderFilter=button.dataset.filter;
  $('tableWrap').scrollTop=0;
  render();
});
$('selectAll').addEventListener('change',e=>{
  for(const id of visibleIds()){
    if(e.target.checked)selected.add(id);
    else selected.delete(id);
  }
  renderSelection();recalc();
});
$('clear').addEventListener('click',()=>{selected.clear();renderSelection();recalc();});
$('removeCompleted').addEventListener('click',archiveSelected);
$('startCalculation').addEventListener('click',()=>{if(!dispatch||!report||planStarted||selected.size)return;planStarted=true;recalc();});
$('reviewArea').addEventListener('change',e=>{
  const select=e.target;
  if(!select.matches('select[data-group]')||!result)return;
  const id=select.dataset.group,order=select.value;
  const g=[...result.reviews,...result.resolved].find(x=>x.id===id);
  if(!g)return;
  if(!order)delete mappings[id];
  else if(order==='__ignore__')mappings[id]=order;
  else{
    const choice=g.options.find(x=>x.id===order);
    if(!choice){renderReviews();return;}
    if(!choice.completed&&choice.eligible<g.count&&!window.confirm('Подходят только '+choice.eligible+' из '+g.count+' вагонов группы. Остальные не будут зачтены. Сопоставить?')){renderReviews();return;}
    mappings[id]=order;
  }
  // Release only competing automatic choices for this correction. Other
  // destinations and explicit assignments retain their previous decisions.
  const ids=new Set(g.options.flatMap(x=>x.ids));
  for(const other of result.resolved)
    if(other.id===id||!other.manual&&ids.has(other.chosen))delete result.matches[other.id];
  recalc();
});
$('orderRows').addEventListener('click',e=>{
  const pathSummary=e.target.closest('.group > summary');
  if(pathSummary){const el=pathSummary.parentElement;openPaths.set(el.dataset.path,!el.open);saveSession();return;}
  if(e.target.closest('.to-review')){switchPage('review');$('reviewArea').scrollTop=0;return;}
  if(e.target.matches('.confirmOwners')) {
    const id=e.target.dataset.id, input=[...document.querySelectorAll('.ownerInput')].find(x=>x.dataset.id===id);
    const names=input.value.split('+').map(x=>x.trim()).filter(Boolean);
    if(!names.length){notify('Укажите собственников.',true);return;}
    ownerDrafts.delete(id);reviewed[id]=names;notify('');recalc();
  }
  if(e.target.matches('.release')) {
    holds.delete(e.target.dataset.id);recalc();
  }
});

$('orderRows').addEventListener('submit',e=>{
  if(!e.target.matches('.extra'))return;
  e.preventDefault();
  const id=e.target.dataset.id;
  const review=result?.rows.find(r=>r.id===id)?.extraReview;
  const values=[...e.target.querySelectorAll('input')].map(el=>el.valueAsNumber);
  if(!review||values.reduce((a,b)=>a+b,0)!==review.required){
    notify('Сумма по собственникам должна совпадать с количеством добавленных вагонов.',true);return;
  }
  confirmedCounts[id]=values;notify('');recalc();
});

function saveSession(){
  if(!dispatch)return;
  stored=storeWork({dispatch,report,files,dispatchFingerprint,planStarted,page,orderFilter,paneOpen,oldReport,
    selected:[...selected],completed:[...completed],holds:[...holds],openDetails:[...openDetails],openPaths:[...openPaths],
    mappings,reviewed,history:restoring||historyOf(result)});
}
async function resume(){
  const s=readWork();
  if(!s)return;
  dispatch=s.dispatch;dispatch.outstay_allowed=outstayAllowed(dispatch.notes);report=s.report;files=s.files;dispatchFingerprint=s.dispatchFingerprint;
  planStarted=s.planStarted;page=s.page;orderFilter=s.orderFilter;paneOpen=!!s.paneOpen;oldReport=s.oldReport;
  selected=new Set(s.selected);completed=new Set(s.completed);holds=new Set(s.holds);
  for(const id of s.openDetails)openDetails.add(id);
  for(const [k,v] of s.openPaths)openPaths.set(k,v);
  mappings=s.mappings;reviewed=s.reviewed;restoring=s.history;restored=true;
  $('ordersFile').textContent=files.orders;$('reportFile').textContent=files.wagons;
  syncFiles();await recalc();
}
$('forget').addEventListener('click',async()=>{
  if(!window.confirm('Очистить загруженные данные, отметки и подборку этой вкладки и отключить папку? Исходные файлы сохранятся.'))return;
  dispatch=null;revision++;forgetWork();
  await disconnectFolder();
  try{sessionStorage.removeItem(completionKey);}catch{}
  location.reload();
});

// The folder is read-only. Only a user gesture can open the picker or renew
// permission. No timer should ever prompt or interrupt an operator's edits.
const nativeFolders=typeof window.showDirectoryPicker==='function';
let directory=null,auto=true,access=false,scanning=false,generation=0;
let catalog=folderCatalog(readDocument),pending=null,declined='',lastCheck=0;
let memoryOnly=false,initializing=true;
function folderControls(){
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
  return newerOrder(item,dispatch,dispatchFingerprint,files.orderModified);
}
function blocked(){
  return loading||$('workspace').getAttribute('aria-busy')==='true'||
    document.activeElement?.matches('.ownerInput,.extra input,.match-select')||!!document.querySelector('dialog[open]');
}
async function applyDocuments(pair,decision=''){
  const orders=pair.orders,idleReport=pair.wagons;
  const orderId=orders?.fingerprint||orders?.id;
  if(dispatch&&newDispatch(orders)&&orderId!==declined&&decision!=='accept'){
    const date=orders.data.dates?.[0]||'';
    folderNotice('Новая разнарядка «'+orders.name+'» '+date+'. При переходе текущий выбор и сопоставления сбросятся.',pair);
    return;
  }
  const changed=newDispatch(orders)&&(!dispatch||decision==='accept');
  if(changed&&!await importFile('orders',orders,orders))return;
  if(dispatch&&newerReport(idleReport,dispatch,report)){
    if(!await importFile('wagons',idleReport,idleReport))return;
  }else if(changed&&report&&!freshness(dispatch,report)){
    planStarted=true;await recalc();
  }
  const errors=pair.errors;
  $('folderLog').textContent=errors.slice(0,5).map(x=>x.name+' — '+x.message).join('\n');
  const recent=errors.find(x=>!pair[x.kind]||x.modified>=pair[x.kind].modified);
  if(recent)folderNotice('Не удалось прочитать «'+recent.name+'». '+recent.message+' Используются последние доступные данные.');
  else if(!dispatch)folderNotice('В папке пока нет разнарядки. Сохраните в неё файл ODS, XLSX или XLSM.');
  else if(!report)folderNotice('Разнарядка загружена. В папке пока нет подходящего PDF.');
  else if(!orders&&!idleReport)folderNotice('В папке нет документов для обновления. Текущие данные сохранены.');
  else if(!directory)folderNotice('Папка проверена разово. Для следующего обновления выберите её снова.');
  else folderNotice();
}
async function checkFolder(manual=false,once=null){
  if(scanning||(!directory&&!once)||loading||(!manual&&(!auto||!access||document.hidden||blocked())))return;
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
    if(!dispatch)folderNotice('Ищу разнарядку и отчёт в папке…');
    const pair=await catalog(items,dispatch,active);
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
$('acceptDispatch').onclick=async()=>{
  if(!pending||loading||scanning)return;
  const pair=pending;folderNotice();
  await applyDocuments(pair,'accept');
};
$('keepDispatch').onclick=async()=>{
  if(!pending||loading||scanning)return;
  const pair=pending;declined=pair.orders.fingerprint||pair.orders.id;
  folderNotice();
  await applyDocuments(pair);
};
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
resume().catch(()=>{forgetWork();notify('Не удалось восстановить работу. Загрузите файлы заново.',true);})
  .then(restoreFolder).finally(()=>{initializing=false;});
setInterval(()=>{if(!initializing)checkFolder();},30000);
document.addEventListener('visibilitychange',()=>{
  if(!initializing&&!document.hidden&&Date.now()-lastCheck>=30000)checkFolder();
});
