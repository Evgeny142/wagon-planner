import {key} from './rules.mjs?v=23';
// Queue and strict window are independent, even when both occur in one note.
export function orderTiming(o){
  const note=key(o.note).replace(/№/gu,'#').normalize('NFKC').toLowerCase();
  const roman=['','i','ii','iii','iv','v','vi','vii','viii','ix','x'];
  const token=note.match(/(?:^|[^\p{L}\d])([ivx]+|[1-9]\d?)(?:\s*[-–]?\s*(?:я|ая|й|ой))?\s*очередь(?!\p{L})/u)?.[1]
    ??note.match(/(?:^|[^\p{L}])очередь\s*[:№#]?\s*([ivx]+|[1-9]\d?)(?![\p{L}\d])/u)?.[1];
  const queue=Number(token)||Math.max(0,roman.indexOf(token));
  const queueLabel=queue?(roman[queue]?.toUpperCase()||queue)+' очередь':'';
  const strict=/(?:^|[^\p{L}])строго(?!\p{L})/u;
  const line=[note,key(o.load_date)].find(s=>strict.test(s));
  if(!line)return {queue,queueLabel};
  const source=line.replace(strict,' ').trim();
  const text=/\d\s*[./]\s*\d/u.test(source)?source:key(o.load_date);
  const dates=[...text.matchAll(/(?<![\d./])(?:(\d{1,2})(?:[./](\d{1,2})(?:[./](\d{4}))?)?\s*[-–—]\s*)?(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?!\d|[./]\d)/gu)];
  const window=dates.length===1&&!/(?:^|\s)(?:до|после|с|не ранее|не позднее)\s+\d/u.test(text)?dates[0]:null;
  return {queue,queueLabel,strictLabel:window?'Строго '+window[0].replace(/\s*[-–—]\s*/gu,'–'):'Строго · сверить',window:window?.slice(1).map(n=>n==null?null:Number(n))??null};
}
// The PDF often omits the year. Use the closest calendar occurrence to
// the dispatch, never the workstation clock (the PDF can be a saved snapshot).
function calendarDay(day,month,year){
  if(!(year>=1000&&year<=9999&&month>=1&&month<=12&&day>=1&&day<=31))return null;
  const t=Date.UTC(year,month-1,day);
  return new Date(t).getUTCMonth()===month-1?t:null;
}
function nearYear(day,month,anchor){
  const year=new Date(anchor).getUTCFullYear();
  return [year,year-1,year+1].sort((a,b)=>Math.abs(Date.UTC(a,month-1,day)-anchor)-Math.abs(Date.UTC(b,month-1,day)-anchor))[0];
}
export function reportDay(dispatch,report){
  const stamp=key(report.stamp);
  const months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
  const long=stamp.match(/(?:^|\s)(\d{1,2})\s+([а-я]+)(?:\s+(\d{4})(?!\d))?/u);
  const numeric=stamp.match(/(?:^|\s)(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?!\d)/u);
  if(!numeric&&!long)return null;
  const [,d,m,y]=numeric||long;
  const month=numeric?Number(m):months.indexOf(m)+1;
  if(y)return calendarDay(+d,month,+y);
  const ref=dispatch?.dates?.join(' ').match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/u);
  const anchor=ref?calendarDay(+ref[1],+ref[2],+ref[3]):null;
  return anchor==null?null:calendarDay(+d,month,nearYear(+d,month,anchor));
}
function strictRange(timing,day){
  if(day==null||!timing.window)return null;
  const [d1,m1,y1,d2,m2,y2]=timing.window;
  const crossesYear=m1>m2?1:0;
  const endYear=y2??(y1?y1+crossesYear:nearYear(d2,m2,day));
  const start=calendarDay(d1??d2,m1??m2,y1??endYear-crossesYear);
  const end=calendarDay(d2,m2,endYear);
  return start==null||end==null||start>end?null:{start,end};
}
export function strictDistance(timing,day){
  const range=strictRange(timing,day);
  return range?Math.max(range.start-day,day-range.end,0):Infinity;
}
export function dateStatus(timing,day){
  if(!timing.strictLabel)return '';
  const range=strictRange(timing,day);
  if(!range)return 'unknown';
  const {start,end}=range;
  return day<start?'early':day>end?'late':day===end?'last':'active';
}

// A strict date can raise priority within a queue, never jump an earlier one.
export function pickPriority(o){
  const queue=o.timing.queue||(o.priority>0&&o.priority<4?o.priority:0);
  const urgent=o.dateStatus==='last'||o.dateStatus==='active';
  if(!queue)return urgent?0:200;
  return queue*2-(urgent?1:0);
}

// Canonical timestamp including the clock, even when the year is absent.
export function parseStamp(value,dispatch={}){
  const s=key(value).replace(/^.*?простой вагонов на\s*/u,'');
  const date=s.match(/^(\d{1,2})(?:\s+([а-я]+)|[./](\d{1,2}))(?:[./\s]+(\d{4})(?!\d))?\s*(?:г\.?\s*)?(\d{1,2})\s*(?:час[а-я.]*|ч\.?|:)\s*(\d{1,2})(?!\d)/u);
  if(!date)return null;
  const [,d,m,mm,y,h,min]=date;
  const month=mm?+mm:'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ').indexOf(m)+1;
  if(+h>23||+min>59||calendarDay(+d,month,+(y||2000))==null)return null;
  const day=reportDay(dispatch,{stamp:s});
  return {day:+d,month,year:y?+y:null,hour:+h,minute:+min,time:day==null?null:day+(+h*60+ +min)*60000};
}
export function reportTime(dispatch,report){
  if(!report?.stamp)return null;
  let year='',latest='';
  for(const w of report.wagons||[]){
    const match=w.arrival?.match(/(\d{2})\.(\d{2})\.(\d{4})/u);
    if(!match)continue;
    const date=match[3]+match[2]+match[1];
    if(date>latest){latest=date;year=match[0];}
  }
  return parseStamp(report.stamp,year?{dates:[year]}:dispatch)?.time??null;
}
export function freshness(dispatch,report){
  const time=reportTime(dispatch,report);
  if(time==null)return 'Не удалось однозначно определить дату отчёта. Сверьте её вручную.';
  const dates=(dispatch?.dates||[]).flatMap(s=>[...s.matchAll(/(\d{1,2})[./](\d{1,2})[./](\d{4})/gu)])
    .map(([,d,m,y])=>calendarDay(+d,+m,+y)).filter(t=>t!=null);
  if(dates.length&&(time<Math.min(...dates)||time>=Math.max(...dates)+86400000))
    return 'Дата PDF вне периода разнарядки. Проверьте актуальность файлов.';
  return '';
}

// Dates rank compatible PDF groups only. A past loading date never closes an order.
export function groupStart(o,day){
  if(day==null)return Infinity;
  const strict=strictRange(o.timing,day);
  if(strict)return strict.start;
  const dates=[...key(o.load_date).matchAll(/(?<![\d./])(?:(\d{1,2})(?:[./](\d{1,2})(?:[./](\d{4}))?)?\s*[-–—]\s*)?(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?(?!\d|[./]\d)/gu)];
  if(dates.length!==1)return Infinity;
  const window=dates[0].slice(1).map(n=>n==null?null:Number(n));
  return strictRange({window},day)?.start??Infinity;
}
