/* Pure presentation model for the read-only Automations section. */
(() => {
 const labels=Object.freeze({active:'Consent aktif',expired:'Consent kedaluwarsa',revoked:'Consent dicabut',unverified:'Perlu pemeriksaan'});
 const reviews=Object.freeze({pending:'Menunggu review',succeeded:'Review selesai',cancelled:'Review dibatalkan'});
 const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
 const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
 function format(data){
  if(data?.version!==1||!Array.isArray(data.schedules)||data.schedules.length>8||typeof data.truncated!=='boolean'||(data.truncated&&data.schedules.length!==8))throw Error('invalid schedule list');
  const seen=new Set(),rows=[];
  for(const s of data.schedules){
   if(!s||!id(s.workspaceId)||!id(s.scheduleId)||typeof s.workspaceTitle!=='string'||!s.workspaceTitle.length||s.workspaceTitle.length>180||!Number.isSafeInteger(s.consentVersion)||s.consentVersion<1||!Object.hasOwn(labels,s.status))throw Error('invalid schedule');
   const key=JSON.stringify([s.workspaceId,s.scheduleId]);if(seen.has(key))throw Error('duplicate schedule');seen.add(key);
   let detail=s.workspaceTitle+' · '+s.scheduleId;
   if(s.status==='unverified'){
    if(s.intervalSeconds!==null||s.nextDue!==null||s.expiresAt!==null||s.latestReview!==null)throw Error('invalid unverified schedule');
   }else{
    if(!Number.isSafeInteger(s.intervalSeconds)||s.intervalSeconds<60||s.intervalSeconds>2592000||!time(s.nextDue)||!time(s.expiresAt))throw Error('invalid schedule timing');
    detail+=' · interval '+s.intervalSeconds+' detik · consent sampai '+new Date(s.expiresAt*1000).toLocaleString('id-ID');
    if(s.status==='active')detail+=' · slot berikut tercatat '+new Date(s.nextDue*1000).toLocaleString('id-ID');
    if(s.latestReview!==null){const r=s.latestReview;if(!r||!id(r.taskId)||!time(r.dueAt)||!Object.hasOwn(reviews,r.status))throw Error('invalid review');detail+=' · '+reviews[r.status];}
   }
   rows.push({heading:labels[s.status],detail});
  }
  return {rows,status:rows.length?'Menampilkan '+rows.length+' jadwal tercatat.'+(data.truncated?' Sebagian jadwal belum ditampilkan.':''):'Belum ada jadwal tersimpan.'};
 }
 globalThis.BorAutomationScheduleView=Object.freeze({format});
})();
