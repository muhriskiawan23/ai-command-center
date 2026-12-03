// Bounded continuation for explicitly counted numbered lists. No inference or
// provider configuration here: caller must use the existing metered gateway.
export function requestedListCount(message) {
  const text=String(message||"").trim();
  const match=text.match(/^(?:(?:tolong|coba|please)\s+)?(?:sebutkan|tuliskan|buatkan|berikan|daftarkan|list|give me|generate|write)\s+(?:daftar\s+)?(\d{1,3})\s+(?:nama(?:[- ]nama)?|contoh|ide|judul|kata|kalimat|pertanyaan|item|poin|names?|examples?|ideas?|titles?|words?|sentences?|questions?|items?)\b/i);
  const n=Number(match?.[1]);
  return Number.isSafeInteger(n)&&n>=20&&n<=300?n:0;
}
export function numberedListPrefix(text,target,limited=false) {
  const lines=String(text||"").trim().split(/\r?\n/);
  const items=[];let started=false;
  for(const raw of lines){
    const line=raw.trim();
    if(!line)continue;
    const m=line.match(/^(\d{1,3})[.)]\s+(.+)$/);
    if(!m){if(started)break;continue;}
    if(Number(m[1])!==items.length+1||items.length>=target)break;
    started=true;items.push(m[2].trim());
  }
  // A token-limited last item could be cut mid-word. Recreate that item.
  if(limited&&items.length)items.pop();
  return items;
}
export function mergeNumberedContinuation(items,tail,target,limited=false){
  const next=[...items],seen=new Set(items.map(x=>x.normalize("NFKC").toLowerCase().trim()));
  const lines=String(tail||"").trim().split(/\r?\n/).filter(x=>x.trim());
  if(limited)lines.pop();
  for(const raw of lines){
    if(next.length>=target)break;
    const m=raw.trim().match(/^(\d{1,3})[.)]\s+(.+)$/);
    if(!m||Number(m[1])!==next.length+1)break;
    const value=m[2].trim(),key=value.normalize("NFKC").toLowerCase();
    if(!value||seen.has(key))break;
    next.push(value);seen.add(key);
  }
  return {items:next,complete:next.length===target&&new Set(next.map(x=>x.normalize("NFKC").toLowerCase().trim())).size===target};
}
export const formatNumberedList=items=>items.map((item,i)=>(i+1)+". "+item).join("\n");
