// QA only. A calendar-bound cron can recur annually; expiry blocks later work.
export function planScan8DateCron(start,end){
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1000000000||end-start!==2700)throw Error('invalid_scan8_window');
 const slots=[];
 for(let t=Math.ceil(start/60)*60;t<end;t+=60){
  const d=new Date(t*1000);
  if(d.getUTCMinutes()%10===7)slots.push(t);
 }
 const groups=new Map();
 for(const t of slots){const d=new Date(t*1000),key=[d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1].join(' ');const group=groups.get(key)??[];group.push(d.getUTCMinutes());groups.set(key,group);}
 return [...groups].map(([key,minutes])=>({cron:minutes.join(',')+' '+key+' *',slots:slots.filter(t=>{const d=new Date(t*1000);return [d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1].join(' ')===key;})}));
}
// Hosted QA only: allow bounded delivery jitter, never another cron or window.
// Use the admitted calendar slot as the normalized scheduler timestamp.
export function admittedScan8DateSlot(event,start,end,now){
 if(!Number.isSafeInteger(now)||now<start||now>=end||!Number.isSafeInteger(event?.scheduledTime)||event.scheduledTime<0)return null;
 // The QA telemetry surface represents scheduled time in seconds; Workers
 // events normally use milliseconds. Admit either only inside the exact slot.
 const raw=event.scheduledTime;
 const received=raw>=1000000000000?raw/1000:raw;
 if(received>now+0.999||received<start||received>=end)return null;
 try{
  const group=planScan8DateCron(start,end).find(g=>g.cron===event.cron);
  if(!group)return null;
  return group.slots.find(slot=>received>=slot&&received<slot+60&&now>=slot&&now<=slot+90)??null;
 }catch{return null;}
}
export function matchesScan8DateCron(event,start,end,now){
 return admittedScan8DateSlot(event,start,end,now)!==null;
}
// Normalize only an admitted calendar event into the original scheduler contract.
export function createDateBoundScan8Probe({probe,canonicalCron,now=()=>Math.floor(Date.now()/1000)}){
 if(typeof probe?.scheduled!=='function'||typeof canonicalCron!=='string')throw Error('invalid_scan8_probe');
 return {async fetch(){return new Response(null,{status:404});},async scheduled(event,env){
  if(typeof event?.noRetry!=='function')return;
  event.noRetry();
  if(Object.keys(env??{}).sort().join(',')!=='DB,QA_SCAN8_WINDOW'||typeof env.QA_SCAN8_WINDOW!=='string'||!/^scan8-qa:[0-9]{10}:[0-9]{10}$/.test(env.QA_SCAN8_WINDOW))return;
  const [,a,b]=env.QA_SCAN8_WINDOW.split(':');
  const slot=admittedScan8DateSlot(event,Number(a),Number(b),now());
  if(slot===null)return;
  return probe.scheduled({cron:canonicalCron,scheduledTime:slot*1000,noRetry(){}},env);
 }};
}
