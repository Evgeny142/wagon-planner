export const clean=v=>String(v??'').replace(/\s+/gu,' ').trim();
export const key=v=>clean(v).toLocaleLowerCase('ru').replace(/ё/g,'е');
const ownerToken=v=>key(v).replace(/[\s.]+/gu,'');
// The PDF distinguishes the wagon type in the owner label. Keep the
// original label for display and the type check, but unify FGK ownership.
const fgkInnov=/^фгка[гк]иннов(?:ац(?:ионн[а-я]*)?)?$/u;
export const innovativeOwner=v=>fgkInnov.test(ownerToken(v));
// A client wagon is not released to the next owner until the PDF actually changes.
export const awaitingTransfer=v=>ownerToken(v)==='собкл(снк)';
export function ownerKey(v){
  const token=ownerToken(v);
  if(innovativeOwner(v)||/^фгка[гк]$/u.test(token))return 'фгкаг';
  // Abbreviation in the dispatch and full label in the PDF, confirmed by operator.
  if(token==='тлрус'||token==='транлогрус')return 'транлогрус';
  if(token==='модум'||/^модум[-‐‑–—]транс$/u.test(token))return 'модум-транс';
  if(/^снк[-‐‑–—]холдинг$/u.test(token))return 'снкхолдинг';
  return token;
}
export const onlyUniversal=v=>/^(?:0|ноль)$|(?:^|[^\d])0\s*(?:ваг[а-я.]*\s*)?иннов|иннов[а-я.]*\s*(?:вагон[а-я.]*\s*)?[:=—–-]?\s*0(?!\d)|только\s+универсальн[а-я]*|иннов[а-я.]*\s*(?:вагон[а-я.]*\s*)?(?:не\s+(?:брать|берем|грузить|грузим|допуск[а-я]*)|запрещ[а-я]*)|(?:не\s+(?:брать|берем|грузить|грузим|допуск[а-я]*)|запрещ[а-я]*)\s+иннов[а-я.]*|без\s+иннов[а-я.]*/u.test(key(v));
export const directionKey=v=>key(v).replace(/\s*\(\s*\d+\s*\)\s*$/u,'').trim();
export function fractionKey(v){
  let s=key(v).replace(/\s/gu,'').replace(/[–—]/gu,'-');
  return s.includes('бх')?'бх':s.replace(/^щ(?:ебень)?/u,'').replace(/[/*]/gu,'-').replace(/,/g,'.');
}
export function ownerParts(v){
  const raw=clean(v), complex=/\d|\(|\)|оборудован|подход/iu.test(raw);
  const owners=[...new Set(raw.split(/[+;]/u).filter(x=>!/оборудован/iu.test(x)).map(x=>x.trim().replace(/^\d+\s*:\s*/u,'').replace(/^\d+\s*(?:ваг\.?\s*)?/iu,'').replace(/\s*\([^)]*\)\s*$/u,'').trim()).filter(Boolean))];
  return {owners,complex};
}
/** Recognize explicit owner quantities, not arbitrary numbers in free text.
 * Additional quotas are caps on the new pick, not on the original group.
 * Whole-order quotas describe the completed composition. */
export function ownerLimits(value,quantity){
  const raw=clean(value);
  if(!/\d/u.test(raw))return null;
  const invalid={mode:'unresolved'};
  const parts=raw.split(/[+;]/u).map(clean);
  if(parts.some(x=>!x))return invalid;
  let mode='total',prepared=0;
  const base=parts[0]?.match(/^(\d+)\s*(?:ваг(?:\.|онов|она|он)?\s*)?(?:оборудован[а-я]*|нагружен[а-я]*|погружен[а-я]*)\.?$/iu);
  if(base){mode='additional';prepared=Number(base[1]);parts.shift();}
  if(!parts.length||!Number.isSafeInteger(prepared)||prepared<0||prepared>quantity)return invalid;
  const expected=quantity-prepared;
  const header=parts[0].match(/^(\d+)\s*:\s*/u);
  if(header){
    if(Number(header[1])!==expected)return invalid;
    parts[0]=parts[0].slice(header[0].length);
  }
  const limits=new Map(),flexible=new Map();
  for(const part of parts){
    const m=part.match(/^(\d+)\s*(?:ваг\.\s*|ваг(?:онов|она|он)?\s+)?(.+)$/iu);
    const name=m?m[2]:part;
    if(/\([^)]*\d[^)]*\)/u.test(name))return invalid;
    const count=m?Number(m[1]):0,label=clean(name.replace(/\s*\([^)]*\)\s*$/u,''));
    // Do not guess whether extra text or numbers are a quota expression.
    if(!Number.isSafeInteger(count)||count<0||count>quantity||!label||/\d|[:()=<>/]|оборудован|нагружен|не более|только/iu.test(label))return invalid;
    const k=ownerKey(label);
    if(!k||!/[\p{L}]/u.test(label))return invalid;
    if(!m){
      if(limits.has(k)||!/^['"«„\p{L}]/u.test(label)||/^(?:до|от|по|не|не менее|остаток|кроме|вместо|или|свыше)(?:\s|$)/iu.test(label))return invalid;
      if(!flexible.has(k))flexible.set(k,label);
      continue;
    }
    if(flexible.has(k))return invalid;
    const prev=limits.get(k);
    limits.set(k,{key:k,label:prev?.label??label,count:(prev?.count??0)+count});
  }
  const entries=[...limits.values()];
  const rest=expected-entries.reduce((n,x)=>n+x.count,0);
  if(rest<0)return invalid;
  if(flexible.size){
    // One shared balance. No flexible owner can consume a mandatory place.
    const labels=[...flexible.values()];
    entries.push({key:'',label:'Остаток ('+labels.join(', ')+')',count:rest});
    const automatic=mode==='total'&&!/[()]|подход|согласован/iu.test(raw);
    return {mode,prepared,entries,flexKeys:[...flexible.keys()],labels:[...limits.values()].map(e=>e.label).concat(labels),automatic};
  }
  if(rest!==0)return invalid;
  return {mode,prepared,entries};
}
export const compatible=(o,w)=>key(o.kind)===key(w.kind)&&o.ownerKeys.has(ownerKey(w.owner));
export const fgk='фгкаг';
export const quotaStation=v=>directionKey(v).replace(/(?<![\p{L}\p{N}])сугрут(?![\p{L}\p{N}])/gu,'сургут');
// Empty keys cannot be owners. Reserve one for the shared remainder.
export const quotaKey=(o,k)=>o.ownerLimits?.flexKeys?.includes(k)?'':k;
export const ownerCap=(o,k)=>o.pickCaps?o.pickCaps.get(quotaKey(o,k))??0:Infinity;
