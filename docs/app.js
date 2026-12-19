import * as pdf from './vendor/pdf.mjs';
import {readOrders, readWagons,ownerKey} from './importers.mjs?v=20261219-caps1';
import {makePlan,reportGroupMembers,sameGroup,formatGroupDirection,matchedDestination} from './planner.mjs?v=20261219-caps1';
pdf.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = n => n == null ? '—' : new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(n)+'%';
const stateLabels = {complete:'Собран',possible:'Можно собрать',partial:'Частично',short:'Нет подборки',review:'Сверить'};
let dispatch=null, report=null, result=null, selected=new Set(), mappings={}, reviewed={}, holds=new Set(), completed=new Set(), dispatchFingerprint=null, revision=0;
let planStarted=false;
const openDetails=new Map(),openPaths=new Map();
let files={orders:'',wagons:''};
const completionKey='wagon-planner:completed:v1';
const activeOrders=()=>dispatch?.orders.filter(o=>!completed.has(o.id))||[];

// Persist only the fingerprint and row positions, never the source documents
// or identifying order/vehicle data. A different dispatch starts a fresh list.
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
async function importFile(kind, file) {
  if (!file) return;
  // Loading a PDF after a dispatch is ready is the user's normal signal to
  // start. A preloaded PDF must never trigger the first calculation of a new dispatch.
  const readyDispatch=kind==='wagons'&&dispatch&&!planStarted&&!selected.size?dispatch:null;
  const input=kind==='orders'?$('ordersInput'):$('reportInput');
  input.disabled=true;
  notify('Обрабатываю документ…');
  try {
    const limit=30*1024*1024;
    if(file.size>limit)throw Error('Размер файла превышает 30 МБ.');
    const buffer=await file.arrayBuffer();
    const data=kind==='orders'?await readOrders(buffer,file.name):
      await readWagons(buffer,pdf,(n,total)=>notify('Читаю PDF: страница '+n+' из '+total+'…'));
    const previous=kind==='wagons'?result:null;
    if (kind==='orders') {
      const fingerprint=await fileFingerprint(buffer);
      completed=loadCompleted(data,fingerprint);
      dispatchFingerprint=fingerprint;
      dispatch=data;
      planStarted=false;
      result=null;
      selected.clear(); mappings={}; reviewed={}; holds.clear();openDetails.clear();openPaths.clear();
      saveCompleted();
    } else {
      if(report){
        const members=reportGroupMembers(data);
        const oldMembers=previous?.members||reportGroupMembers(report);
        for(const id of Object.keys(mappings))if(!sameGroup(oldMembers,members,id))delete mappings[id];
      }
      report=data;
      if(readyDispatch&&dispatch===readyDispatch&&!selected.size)planStarted=true;
    }
    files[kind]=file.name;
    $(kind==='orders'?'ordersFile':'reportFile').textContent=file.name;
    notify('');
    await recalc(previous);
  } catch(e) {
    notify(e.message+' Последние успешно загруженные данные сохраняются.',true);
  } finally {input.disabled=false;input.value='';}
}
async function recalc(previous=null) {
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
    const payload={dispatch, report, selected:[...selected], mappings, reviewed, holds:[...holds], completed:[...completed], previous:result};
    await new Promise(resolve=>setTimeout(resolve,0));
    if(seq!==revision)return;
    const next=makePlan(payload.dispatch,payload.report,payload.selected,payload.mappings,payload.reviewed,payload.holds,payload.completed,payload.previous);
    if (seq!==revision) return;
    if (previous) {
      const completed=new Set(previous.rows.filter(r=>r.state==='complete').map(r=>r.id));
      for (const r of next.rows) {
        if (completed.has(r.id)&&r.state!=='complete') holds.add(r.id);
      }
      if ([...holds].some(id=>!payload.holds.includes(id))) {
        await recalc();
        return;
      }
    }
    result=next;
    render();
  } catch(e) {
    if(seq===revision) { planStarted=false;result=null;notify(e.message,true);render(); }
  } finally {if(seq===revision)$('workspace').setAttribute('aria-busy','false');}
}
function toggle(id, checked) {
  if(completed.has(id))return;
  if (checked) selected.add(id); else selected.delete(id);
  renderSelection();
  recalc();
}
function renderSelection() {
  const count=activeOrders().length;
  const calculated=planStarted&&!!result;
  $('selectionText').textContent=selected.size?'Выбрано нарядов: '+selected.size+(calculated?' · расчёт без повторного использования вагонов':''):calculated?'Выберите наряды для подборки':'Активных нарядов: '+count;
  if(!count)$('selectionText').textContent='Нет активных заявок';
  $('clear').disabled=!selected.size;
  $('removeCompleted').disabled=!selected.size;
  $('startCalculation').hidden=planStarted||!report;
  $('startCalculation').disabled=!!selected.size;
  $('selectAll').disabled=!count;
  $('selectAll').checked=count>0&&selected.size===count;
  $('selectAll').indeterminate=selected.size>0&&selected.size<count;
}
function archiveSelected() {
  const orders=activeOrders().filter(o=>selected.has(o.id));
  if(!orders.length)return;
  if(planStarted&&orders.some(o=>result?.rows.find(x=>x.id===o.id)?.state!=='complete')&&
      !window.confirm('Некоторые выбранные наряды не подтверждены отчётом как полностью собранные. Убрать выбранные наряды ('+orders.length+') как выполненные?'))return;
  for(const o of orders)completed.add(o.id);
  selected.clear();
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
function renderCompleted() {
  const orders=dispatch.orders.filter(o=>completed.has(o.id));
  $('completedBox').hidden=!orders.length;
  if(!orders.length)$('completedBox').open=false;
  $('completedSummary').textContent='Выполненные заявки ('+orders.length+')';
  $('completedRows').innerHTML=orders.map(o=>'<div class="completed-row"><div><strong>'+esc(o.request)+' · '+esc(o.destination)+' · '+esc(o.fraction)+'</strong><span class="sub">'+esc(o.order)+' · '+o.quantity+' ваг. · '+esc(o.owners_raw)+'</span></div><button type="button" class="secondary restore-order" data-id="'+esc(o.id)+'">Восстановить</button></div>').join('');
}
function render() {
  const calculated=planStarted&&!!result;
  $('empty').hidden=true;$('workspace').hidden=false;
  $('subtitle').textContent=[dispatch.dates.join(' · '),report?.stamp].filter(Boolean).join(' · ');
  $('metrics').innerHTML=calculated?'<div class="metric"><b>'+result.report_count+'</b> вагонов в отчёте</div><div class="metric"><b>'+result.empty_count+'</b> порожних ПВ</div>':'';
  $('preparationHint').hidden=calculated;
  $('preparationHint').textContent='Отметьте выполненные наряды и нажмите «Убрать выполненные». '+(report?'Когда список готов, нажмите «Рассчитать».':'Затем загрузите PDF-отчёт простоя.');
  for(const id of ['assignedHead','availableHead','possibleHead'])$(id).hidden=!calculated;
  $('orders').className=calculated?'':'preparation';
  $('notesArea').innerHTML=dispatch.notes.length?'<details class="note-box"><summary>Указания разнарядки ('+dispatch.notes.length+')</summary><ul>'+dispatch.notes.map(n=>'<li>'+esc(n)+'</li>').join('')+'</ul><p class="mini muted">Неоднозначные текстовые ограничения и согласования необходимо сверить вручную перед использованием плана.</p></details>':'';
  $('orderRows').innerHTML=activeOrders().map(o=>{
    const r=calculated?result.rows.find(x=>x.id===o.id):null;
    return '<tr class="'+(r?.state||'')+(selected.has(o.id)?' selected':'')+'" data-id="'+esc(o.id)+'">'+
      '<td class="check"><input aria-label="Выбрать наряд '+esc(o.order)+'" type="checkbox" data-id="'+esc(o.id)+'" '+(selected.has(o.id)?'checked':'')+'></td>'+
      '<td>'+esc(o.request)+'<span class="sub">'+esc(o.order)+'</span></td>'+
      '<td class="destination">'+esc(calculated?matchedDestination(o,result.resolved):o.destination)+'<span class="sub">'+esc(o.railway)+(o.load_date?' · '+esc(o.load_date):'')+'</span></td>'+
      '<td>'+esc(o.fraction)+'</td><td class="owners" title="'+esc(o.owners_raw)+'">'+esc(o.owners_raw)+'</td>'+
      '<td class="numeric">'+o.quantity+'</td>'+
      (r?'<td class="numeric">'+r.assigned+'</td><td class="numeric">'+r.available+'</td><td><span class="state">'+esc(pct(r.possible_pct))+' · '+stateLabels[r.state]+'</span></td>':'')+'</tr>';
  }).join('')||'<tr class="no-orders"><td colspan="'+(calculated?9:6)+'">Все заявки убраны из рабочей разнарядки. При необходимости восстановите их ниже.</td></tr>';
  renderSelection();
  $('details').innerHTML=calculated&&selected.size?
    '<div class="detail-section-head"><h2>Подбор вагонов</h2>'+(selected.size>1?'<p>В совместную подборку каждый вагон входит не более одного раза.</p>':'')+'</div>'+
    activeOrders().filter(o=>selected.has(o.id)).map(o=>detail(o,result.rows.find(r=>r.id===o.id))).join(''):'';
  renderCompleted();
  renderReviews();
}
function detail(o,r) {
  const picked=new Set(r.wagons.map(w=>w.number));
  const groups=new Map();
  for (const w of r.matching) {
    const k=w.station+' · '+w.path;
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(w);
  }
  const parts=[...groups].sort((a,b)=>Math.max(...b[1].map(w=>w.hours))-Math.max(...a[1].map(w=>w.hours))).map(([k,ws])=>{
    const pathKey=JSON.stringify([o.id,k]),opened=openPaths.get(pathKey)??ws.some(w=>picked.has(w.number));
    return '<details class="group" data-path="'+esc(pathKey)+'" '+(opened?'open':'')+'><summary>'+esc(k)+'<span class="right">'+ws.filter(w=>picked.has(w.number)).length+' в подборке / '+ws.length+' кандидатов</span></summary>'+
    '<table><thead><tr><th>Вагон</th><th>Собственник</th><th>Простой, ч</th><th>Состояние</th><th>Подбор</th></tr></thead><tbody>'+
    ws.map(w=>'<tr><td>'+esc(w.number)+'</td><td>'+esc(w.owner)+'</td><td>'+w.hours+'</td><td>'+esc(w.cargo)+'</td><td>'+(picked.has(w.number)?'✓':'—')+'</td></tr>').join('')+
    '</tbody></table></details>';
  }).join('');
  const additional=r.possible_pct==null?0:Math.max(0,r.possible_pct-r.current_pct);
  const open=openDetails.get(o.id)??selected.size===1;
  const notices=[...r.issues,...(r.notices||[])];
  const q=r.innovation;
  const quotaText=q?(q.onlyUniversal||!q.limit?'Иннов. ФГК: не брать':'Иннов. ФГК: лимит '+q.limit+' на станцию · назначено '+q.occupied+' · остаток до подбора '+q.remaining):'';
  const ownerCapText=r.ownerCaps?.length&&r.state!=='complete'?'Лимиты подбора: '+r.ownerCaps.map(x=>x.label+' '+x.picked+'/'+x.limit).join(' · '):'';
  const checks=(ownerCapText?'<p class="detail-note">'+esc(ownerCapText)+'</p>':'')+(quotaText?'<p class="detail-note">'+esc(quotaText)+'</p>':'')+(o.note?'<p class="detail-note">'+esc(o.note)+'</p>':'')+
    (notices.length?'<ul class="warning detail-warnings">'+notices.map(i=>'<li>'+esc(i)+'</li>').join('')+'</ul>':'')+
    (holds.has(o.id)?'<button class="secondary release" data-id="'+esc(o.id)+'">Подтвердить повторный подбор</button>':'')+
    (o.complex?'<div class="review-row"><label>Сверенные собственники (через +)<input class="ownerInput" data-id="'+esc(o.id)+'" value="'+esc((reviewed[o.id]||o.owners).join(' + '))+'"></label><button class="secondary confirmOwners" data-id="'+esc(o.id)+'">Подтвердить</button></div><p class="mini muted">Перед подтверждением проверьте исходные количества, уже оборудованные вагоны и особые условия. Распознанные количества собственников и лимиты инновационных ФГК учитываются автоматически. Остальные условия сверяйте вручную.</p>':'');
  return '<article class="detail-card '+r.state+'" data-order="'+esc(o.id)+'"><header class="detail-head"><div><h3>'+esc(matchedDestination(o,result.resolved))+' · '+esc(o.fraction)+'</h3><p>Заявка '+esc(o.request)+' · '+esc(o.order)+' · '+esc(o.owners_raw)+'</p></div><span class="state">'+stateLabels[r.state]+'</span></header>'+
    '<div class="detail-numbers"><div><small>Собрано</small><b>'+r.assigned+' / '+o.quantity+'</b></div><div><small>Подбор</small><b>'+r.proposed+'</b></div><div><small>Возможно</small><b>'+pct(r.possible_pct)+'</b></div><div class="'+(r.deficit>0?'deficit':'')+'"><small>Дефицит</small><b>'+(r.deficit??'—')+'</b></div></div>'+
    '<div class="progress" role="img" aria-label="Собрано '+esc(pct(r.current_pct))+', возможно '+esc(pct(r.possible_pct))+'"><span class="done" style="width:'+r.current_pct+'%"></span><span class="planned" style="width:'+additional+'%"></span></div>'+
    (checks?'<div class="detail-checks">'+checks+'</div>':'')+
    (parts?'<details class="detail-expand" data-order="'+esc(o.id)+'" '+(open?'open':'')+'><summary><span>Вагоны по путям ('+groups.size+')</span><span class="right">'+r.proposed+' в подборке / '+r.available+' доступно</span></summary><div class="detail-paths">'+parts+'</div></details>':'<p class="detail-no-wagons">'+(r.state==='complete'?'Наряд собран, дополнительный подбор не нужен':'Нет подходящих порожних вагонов')+'</p>')+
    '</article>';
}
function renderReviews() {
  if(!planStarted||!result){$('reviewArea').innerHTML='';return;}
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
        '№ '+o.request,
        otherOrders.some(p=>p.order!==o.order)?o.order:'',
        x.completed?x.quantity+' ваг. · убран':(current?'собрано ':'будет ')+(x.before+x.eligible)+'/'+x.quantity,
        x.total>1&&!current?'нарядов '+x.count+'/'+x.total:'',
        showOwners?ownerNames.join(', '):'',
        !x.completed&&x.eligible<g.count?'подходят '+x.eligible+'/'+g.count:'',
        !x.completed&&x.needsReview?'нужна сверка':'',
        ...terms,
      ].filter(Boolean).join(' · ');
      return '<option value="'+esc(x.id)+'" '+(current?'selected':'')+' title="'+esc(label)+'">'+esc(label)+'</option>';
    }).join('');
    return '<div class="match-row"><div class="match-group-info"><strong>'+esc(groupName)+' · '+esc(g.fraction)+' · '+g.count+' ваг.</strong><span class="sub">'+esc(g.owners.join(', '))+'</span></div>'+
      '<div class="match-choice"><select class="match-select" data-group="'+esc(g.id)+'" aria-label="Выбрать наряд для '+esc(groupName)+'"><option value="" '+(!g.chosen?'selected':'')+'>'+(choices?'Выберите наряд':'Нет подходящего наряда')+'</option>'+choices+
      '<option value="__ignore__" '+(g.chosen==='__ignore__'?'selected':'')+'>Не относится к разнарядке</option></select>'+
      (g.reason?'<span class="match-warning">'+esc(g.reason)+'</span>':'')+'</div></div>';
  };
  $('reviewArea').innerHTML=(result.reviews.length?'<details class="review-box compact-review" open><summary>Сверка групп ('+result.reviews.length+')</summary><div class="match-list">'+result.reviews.map(renderGroup).join('')+'</div></details>':'')+
    (result.resolved.length?'<details id="matchedGroups" class="review-box compact-review" '+(keepOpen?'open':'')+'><summary>Сопоставленные группы ('+result.resolved.length+')</summary><div class="match-list">'+result.resolved.map(renderGroup).join('')+'</div></details>':'');
}
$('ordersInput').addEventListener('change',e=>importFile('orders',e.target.files[0]));
$('reportInput').addEventListener('change',e=>importFile('wagons',e.target.files[0]));
$('orderRows').addEventListener('change',e=>{if(e.target.matches('input[type=checkbox]'))toggle(e.target.dataset.id,e.target.checked);});
$('orderRows').addEventListener('click',e=>{if(e.target.closest('input,button'))return;const row=e.target.closest('tr[data-id]');if(row)toggle(row.dataset.id,!selected.has(row.dataset.id));});
$('completedRows').addEventListener('click',e=>{const button=e.target.closest('.restore-order');if(button)restoreOrder(button.dataset.id);});
$('selectAll').addEventListener('change',e=>{selected=new Set(e.target.checked?activeOrders().map(o=>o.id):[]); renderSelection();recalc();});
$('clear').addEventListener('click',()=>{selected.clear();renderSelection();recalc();});
$('removeCompleted').addEventListener('click',archiveSelected);
$('startCalculation').addEventListener('click',()=>{if(!dispatch||!report||planStarted||selected.size)return;planStarted=true;recalc();});
$('reviewArea').addEventListener('change',e=>{
  const select=e.target;
  if(!select.matches('select[data-group]')||!result)return;
  const id=select.dataset.group,order=select.value;
  const g=[...result.reviews,...result.resolved].find(x=>x.id===id);
  if(!g)return;
  if(!order){delete mappings[id];delete result.matches[id];}
  else if(order==='__ignore__')mappings[id]=order;
  else{
    const choice=g.options.find(x=>x.id===order);
    if(!choice){renderReviews();return;}
    if(!choice.completed&&choice.eligible<g.count&&!window.confirm('Подходят только '+choice.eligible+' из '+g.count+' вагонов группы. Остальные не будут зачтены. Сопоставить?')){renderReviews();return;}
    mappings[id]=order;
  }
  recalc();
});
$('details').addEventListener('click',e=>{
  const pathSummary=e.target.closest('.group > summary');
  if(pathSummary){const el=pathSummary.parentElement;openPaths.set(el.dataset.path,!el.open);return;}
  const orderSummary=e.target.closest('.detail-expand > summary');
  if(orderSummary){const el=orderSummary.parentElement;openDetails.set(el.dataset.order,!el.open);return;}
  if(e.target.matches('.confirmOwners')) {
    const id=e.target.dataset.id, input=[...document.querySelectorAll('.ownerInput')].find(x=>x.dataset.id===id);
    const names=input.value.split('+').map(x=>x.trim()).filter(Boolean);
    if(!names.length){notify('Укажите собственников.',true);return;}
    reviewed[id]=names;recalc();
  }
  if(e.target.matches('.release')) {
    holds.delete(e.target.dataset.id);recalc();
  }
});
