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
export function matchesScan8DateCron(event,start,end,now){
 if(!Number.isSafeInteger(now)||now<start||now>=end||!Number.isSafeInteger(event?.scheduledTime)||event.scheduledTime%1000!==0)return false;
 try{return planScan8DateCron(start,end).some(g=>g.cron===event.cron&&g.slots.includes(event.scheduledTime/1000)&&event.scheduledTime/1000<=now);}catch{return false;}
}
// Normalize only an admitted calendar event into the original scheduler contract.
export function createDateBoundScan8Probe({probe,canonicalCron,now=()=>Math.floor(Date.now()/1000)}){
 if(typeof probe?.scheduled!=='function'||typeof canonicalCron!=='string')throw Error('invalid_scan8_probe');
 return {async fetch(){return new Response(null,{status:404});},async scheduled(event,env){
  if(typeof event?.noRetry!=='function')return;
  event.noRetry();
  if(Object.keys(env??{}).sort().join(',')!=='DB,QA_SCAN8_WINDOW'||typeof env.QA_SCAN8_WINDOW!=='string'||!/^scan8-qa:[0-9]{10}:[0-9]{10}$/.test(env.QA_SCAN8_WINDOW))return;
  const [,a,b]=env.QA_SCAN8_WINDOW.split(':');
  if(!matchesScan8DateCron(event,Number(a),Number(b),now()))return;
  return probe.scheduled({cron:canonicalCron,scheduledTime:event.scheduledTime,noRetry(){}},env);
 }};
}
