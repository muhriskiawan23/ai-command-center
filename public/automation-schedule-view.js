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
   const scope={workspaceId:s.workspaceId,scheduleId:s.scheduleId,expectedVersion:s.consentVersion};
   const controls={revoke:['active','expired'].includes(s.status)?scope:null,acknowledge:s.status==='active'&&s.latestReview?.status==='pending'?{...scope,expectedDue:s.latestReview.dueAt}:null,renew:s.status==='revoked'&&(!s.latestReview||['succeeded','cancelled'].includes(s.latestReview.status))?scope:null};
   rows.push({heading:labels[s.status],detail,controls});
  }
  return {rows,status:rows.length?'Menampilkan '+rows.length+' jadwal tercatat.'+(data.truncated?' Sebagian jadwal belum ditampilkan.':''):'Belum ada jadwal tersimpan.'};
 }
 function workspaces(data){
  if(!Array.isArray(data?.workspaces)||data.workspaces.length>8||typeof data.workspacesTruncated!=='boolean'||(data.workspacesTruncated&&data.workspaces.length!==8))throw Error('invalid workspace list');
  const seen=new Set();return data.workspaces.map(w=>{if(!id(w?.id)||seen.has(w.id)||typeof w.title!=='string'||!w.title.length||w.title.length>180)throw Error('invalid workspace');seen.add(w.id);return {id:w.id,title:w.title};});
 }
 function dailyProposal(scope,now){
  if(!id(scope?.workspaceId)||!id(scope.scheduleId)||!Number.isSafeInteger(scope.expectedVersion)||scope.expectedVersion<0||scope.expectedVersion===Number.MAX_SAFE_INTEGER||!time(now)||!time(now+604800+300))throw Error('invalid proposal');
  return Object.freeze({workspaceId:scope.workspaceId,scheduleId:scope.scheduleId,expectedVersion:scope.expectedVersion,intervalSeconds:86400,firstDue:now+300,expiresAt:now+604800+300});
 }
 function confirmation(input,proposal,now){
  if(!proposal||!Object.keys(input).every(k=>proposal[k]===input[k])||Object.keys(proposal).length!==10||!id(proposal.consentRef)||proposal.taskAction!=='automations.review_due'||proposal.maxCostMicroUsd!==0||!time(now)||!time(proposal.proposalExpiresAt)||proposal.proposalExpiresAt<=now||proposal.proposalExpiresAt>now+60||proposal.proposalExpiresAt>input.firstDue)throw Error('invalid proposal response');
  return Object.freeze({...input,consentRef:proposal.consentRef,confirmed:true});
 }
 globalThis.BorAutomationScheduleView=Object.freeze({format,workspaces,dailyProposal,confirmation});
})();
