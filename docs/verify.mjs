import {key,ownerKey,quotaKey,awaitingTransfer,directionKey,fractionKey,quotaStation,innovativeOwner,onlyUniversal,fgk} from './rules.mjs?v=24';

// Read the final numbers back from the source report, independently of the
// optimizer's graph, its candidate arrays and the displayed availability.
export function verifyPlan({orders,report,rows,selected,assigned,stations,outstay}){
  const source=new Map(),claimed=new Set(),usage=new Map();
  const fail=msg=>{throw Error('Проверка подборки не пройдена. '+msg);};
  for(const w of report.wagons){
    if(source.has(w.number))fail('Повтор номера '+w.number+' в отчёте.');
    source.set(w.number,w);
  }
  const byId=new Map(orders.map(o=>[o.id,o]));
  if(rows.length!==byId.size||new Set(rows.map(r=>r.id)).size!==rows.length)fail('Неверный список нарядов.');
  for(const r of rows){
    const o=byId.get(r.id),taken=assigned.get(r.id)||[];
    if(!o||r.assigned!==taken.length)fail('Неверный объём наряда.');
    const need=Math.max(0,o.quantity-taken.length),extra=Math.max(0,taken.length-o.quantity);
    if(r.proposed<0||r.proposed>need)fail('Подбор превышает потребность наряда.');
    if((r.surplus??0)!==extra||extra&&(r.current_pct!==100||!r.issues.length&&r.possible_pct!==100))
      fail('Расхождение сверхпланового объёма.');
    if(r.wagons.length!==(selected.has(r.id)?r.proposed:0)||r.issues.length&&r.proposed)fail('Неверный состав подборки.');
    if(!r.issues.length&&r.deficit!==need-r.proposed)fail('Расхождение дефицита.');
    for(const w of taken){
      if(claimed.has(w.number)||!source.has(w.number))fail('Повтор или отсутствие назначенного вагона '+w.number);
      const original=source.get(w.number);
      if(awaitingTransfer(original.owner)||directionKey(original.direction)!==directionKey(o.destination)||key(original.kind)!==key(o.kind)||
        fractionKey(original.cargo)!==fractionKey(o.fraction)||key(original.state)!=='исправный'||
        (o.ownerLimits?.mode!=='additional'&&!o.ownerKeys.has(ownerKey(original.owner))))
        fail('Группа не соответствует наряду. '+w.number);
      claimed.add(w.number);
    }
    const counts=new Map(),types={innov:0,universal:0};
    for(const w of taken)if(ownerKey(w.owner)===fgk)
      types[innovativeOwner(w.owner)?'innov':'universal']++;
    for(const type of ['innov','universal']){
      if(types[type]>o.typeLimits?.[type])fail('Состав группы нарушает ограничение наряда ФГК.');
    }
    for(const item of r.wagons){
      const w=source.get(item.number);
      if(!w||claimed.has(item.number))fail('Вагон отсутствует или учтён дважды. '+item.number);
      claimed.add(item.number);
      const owner=ownerKey(w.owner),cargo=key(w.cargo);
      if(awaitingTransfer(w.owner)||!o.ownerKeys.has(owner)||key(w.kind)!==key(o.kind)||w.direction||key(w.state)!=='исправный'||
        !w.path||key(w.path).includes('тим')||!(cargo==='порож'||outstay&&cargo==='отстой'))
        fail('Неподходящий вагон '+w.number);
      if(item.path!==w.path||item.station!==w.station||item.owner!==w.owner)fail('Расхождение данных вагона '+w.number);
      const quota=quotaKey(o,owner),n=(counts.get(quota)||0)+1;
      counts.set(quota,n);
      if(o.pickCaps&&n>(o.pickCaps.get(quota)??0))fail('Превышен лимит собственника.');
      if(owner!==fgk)continue;
      const d=quotaStation(o.destination),type=innovativeOwner(w.owner)?'innov':'universal';
      if(type==='innov'&&onlyUniversal(o.note))fail('Для наряда запрещены инновационные вагоны.');
      if(++types[type]>o.typeLimits[type])fail('Превышено ограничение наряда ФГК.');
      if(!usage.has(d))usage.set(d,{innov:0,universal:0});
      const limit=stations.get(d)?.[type];
      if(!limit||++usage.get(d)[type]>Math.max(0,(limit.limit??Infinity)-limit.occupied))fail('Превышен лимит ФГК по станции.');
    }
  }
  return true;
}
