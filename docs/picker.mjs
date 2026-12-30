import {formatGroupDirection} from './groups.mjs?v=22';

// A single dialog outside the table. Native modal focus keeps the
// folder watcher from applying a new document while a choice is in progress.
export function groupPicker(dialog,esc,onChoose){
  let anchor=null,row=null,keyboard=false;
  function label(order,menu,destination,reference){
    if(!menu)return '<strong title="'+esc(destination)+'">'+esc(destination)+'</strong>';
    const g=menu.current;
    const number=g?.direction.match(/\(\s*(\d+)\s*\)\s*$/u)?.[1]||'';
    const status=g?(g.manual?'Вручную':'Автоматически')+' · '+g.count+' ваг.':'Группа не назначена';
    const name=g?(number||'без номера'):'не назначена';
    const aria='Выбрать группу · '+order.destination+' · '+name+' · '+reference+' · план '+order.quantity;
    return '<strong class="group-dest">'+esc(order.destination)+
      '<button class="group-number'+(g?.manual?' manual':'')+'" type="button" aria-haspopup="dialog" aria-controls="groupPicker" aria-expanded="false" aria-label="'+esc(aria)+'" title="'+esc(status+' · Изменить группу')+'">'+esc(number)+'</button></strong>';
  }
  function position(){
    if(!dialog.open||!anchor)return;
    const b=anchor.getBoundingClientRect(),gap=6;
    const above=b.top-gap-8,below=innerHeight-b.bottom-gap-8;
    const up=below<dialog.scrollHeight+2&&above>below;
    dialog.style.maxHeight=Math.max(50,up?above:below)+'px';
    dialog.style.left=Math.max(8,Math.min(innerWidth-dialog.offsetWidth-8,b.left))+'px';
    dialog.style.top=Math.max(8,up?b.top-dialog.offsetHeight-gap:b.bottom+gap)+'px';
  }
  function close(){
    if(dialog.open)dialog.close();
    anchor?.setAttribute('aria-expanded','false');
    anchor=null;row=null;
  }
  function open(button,id,{choices,current}){
    anchor=button;row=id;keyboard=button.matches(':focus-visible');
    dialog.innerHTML=choices.map(g=>{
      const active=g===current;
      const title=active?'Текущая группа':current?'Поменять группы местами':'Перенести группу в этот наряд';
      return '<button type="button" data-choice="'+esc(g.id)+'" aria-pressed="'+active+'" title="'+title+'">'+
        '<span>'+esc(formatGroupDirection(g.direction))+'</span><small>'+g.count+' ваг.</small></button>';
    }).join('')+'<button type="button" data-choice="" class="restore-auto" title="Вернуть связанные группы к автоматическому распределению">Автоматически</button>';
    anchor.setAttribute('aria-expanded','true');
    dialog.showModal();
    position();
    (dialog.querySelector('[aria-pressed=true]')||dialog.querySelector('button')).focus({preventScroll:true});
  }
  dialog.addEventListener('pointerdown',()=>{keyboard=false;});
  dialog.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button){
      const b=dialog.getBoundingClientRect();
      if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)close();
      return;
    }
    const id=row;
    close();
    if(button.getAttribute('aria-pressed')!=='true')onChoose(id,button.dataset.choice,keyboard);
  });
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('keydown',e=>{
    keyboard=true;
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    e.preventDefault();
    const list=[...dialog.querySelectorAll('button')],n=list.length;
    const i=list.indexOf(document.activeElement);
    list[e.key==='Home'?0:e.key==='End'?n-1:(i+(e.key==='ArrowDown'?1:-1)+n)%n].focus();
  });
  window.addEventListener('resize',position);
  return {label,open,close};
}
