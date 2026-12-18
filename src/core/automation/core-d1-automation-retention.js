// Cursor-based cleanup for expired, unconfirmed automation consent proposals.
// This is opt-in and requires the additive evaluation schema before activation.
// The caller must hold the exact scheduler lease; all writes and lease release
// are one atomic D1 batch. No task, receipt, confirmed consent or history is deleted.
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const ref=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const cursor=x=>{
 if(x===null)return true;
 try{
  const a=JSON.parse(x);
  return typeof x==='string'&&x.length<=600&&Array.isArray(a)&&a.length===4&&time(a[0])&&a.slice(1).every(ref)&&JSON.stringify(a)===x;
 }catch{return false;}
};
const leaseWhere='id=1 AND generation=? AND cursor_json IS ? AND lease_id IS ? AND lease_until IS ?';
const retentionWhere='id=1 AND expires_at IS ? AND consent_ref IS ?';
const eligible=`p.confirmed_at IS NULL AND p.expires_at<=? AND NOT EXISTS (
 SELECT 1 FROM core_automation_consent_receipts r WHERE r.consent_ref=p.consent_ref
) AND NOT EXISTS (
 SELECT 1 FROM core_automation_consents c WHERE c.user_id=p.user_id AND c.consent_ref=p.consent_ref
)`;
export async function releaseWithRetention(db,now,options={}){
 const {generation,leaseId,leaseUntil,expectedCursor,nextCursor}=options;
 if(typeof db?.prepare!=='function'||typeof db?.batch!=='function'||!time(now)||now<86400||
  !time(leaseUntil)||leaseUntil!==now+90||!Number.isSafeInteger(generation)||generation<1||
  !ref(leaseId)||!cursor(expectedCursor)||!cursor(nextCursor))throw Error('invalid_retention_lease');
 const p=(sql,...args)=>db.prepare(sql).bind(...args);
 const old=await p('SELECT expires_at,consent_ref FROM core_automation_retention_cursor WHERE id=1').first();
 if(!old||!(old.expires_at===null&&old.consent_ref===null||time(old.expires_at)&&ref(old.consent_ref)))throw Error('invalid_retention_cursor');
 const has=old.expires_at!==null,cutoff=now-86400;
 const page=`SELECT json_group_array(json_array(expires_at,consent_ref,user_id,workspace_id,issued_at,intent_digest)) AS page
  FROM (SELECT expires_at,consent_ref,user_id,workspace_id,issued_at,intent_digest
   FROM core_automation_consent_proposals INDEXED BY core_automation_proposal_expiry
   WHERE confirmed_at IS NULL AND expires_at<=?${has?' AND (expires_at,consent_ref)>(?,?)':''}
   ORDER BY expires_at,consent_ref LIMIT 32)`;
 const args=[cutoff,...(has?[old.expires_at,old.consent_ref]:[])];
 const raw=(await p(page,...args).first())?.page;
 if(typeof raw!=='string'||raw.length>24000)throw Error('invalid_retention_page');
 const rows=JSON.parse(raw);
 if(!Array.isArray(rows)||rows.length>32||rows.some(r=>!Array.isArray(r)||r.length!==6||
  !time(r[0])||r[0]>cutoff||!r.slice(1,4).every(ref)||!time(r[4])||
  typeof r[5]!=='string'||!/^[a-f0-9]{64}$/.test(r[5])))throw Error('invalid_retention_page');
 let previous=has?[old.expires_at,old.consent_ref]:null;
 for(const row of rows){
  const current=[row[0],row[1]];
  if(previous&&(current[0]<previous[0]||current[0]===previous[0]&&current[1]<=previous[1]))throw Error('invalid_retention_page');
  previous=current;
 }
 const ids=JSON.stringify(rows.map(r=>r[1]));
 const next=rows.length===32?rows.at(-1).slice(0,2):[null,null];
 const lease=[generation,expectedCursor,leaseId,leaseUntil],oldCursor=[old.expires_at,old.consent_ref];
 const clock='unixepoch()>=? AND unixepoch()<?';
 const guard=(condition,...params)=>p(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'retention conflict' END)`,...params);
 const results=await db.batch([
  guard(`EXISTS (SELECT 1 FROM core_automation_tick_state WHERE ${leaseWhere})
   AND EXISTS (SELECT 1 FROM core_automation_retention_cursor WHERE ${retentionWhere})
   AND (${page})=? AND ${clock}`,...lease,...oldCursor,...args,raw,now,leaseUntil),
  p(`DELETE FROM core_automation_consent_proposals AS p
   WHERE p.consent_ref IN (SELECT value FROM json_each(?)) AND ${eligible}`,ids,cutoff),
  p(`UPDATE core_automation_retention_cursor SET expires_at=?,consent_ref=? WHERE ${retentionWhere}`,...next,...oldCursor),
  p(`UPDATE core_automation_tick_state SET cursor_json=?,lease_id=NULL,lease_until=NULL
   WHERE ${leaseWhere} AND ${clock}`,nextCursor,...lease,now,leaseUntil),
  guard(`EXISTS (SELECT 1 FROM core_automation_tick_state WHERE ${leaseWhere})
   AND EXISTS (SELECT 1 FROM core_automation_retention_cursor WHERE ${retentionWhere})
   AND NOT EXISTS (SELECT 1 FROM core_automation_consent_proposals p
    WHERE p.consent_ref IN (SELECT value FROM json_each(?)) AND ${eligible})
   AND ${clock}`,generation,nextCursor,null,null,...next,ids,cutoff,now,leaseUntil)
 ]);
 if(!Array.isArray(results)||results.length!==5||!results.every(r=>r?.success===true))throw Error('retention_release_unconfirmed');
 return Object.freeze({scanned:rows.length,continuation:next[0]!==null});
}
