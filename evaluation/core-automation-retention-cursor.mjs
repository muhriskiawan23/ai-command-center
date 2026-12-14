// Offline SQLite evaluation only. Not a D1 migration or a runtime entry point.
export const retentionCursorSchema = `CREATE TABLE core_automation_retention_cursor (
 id INTEGER PRIMARY KEY CHECK(id=1), expires_at INTEGER, consent_ref TEXT,
 CHECK((expires_at IS NULL AND consent_ref IS NULL) OR
 (expires_at IS NOT NULL AND expires_at>=0 AND consent_ref IS NOT NULL))
); INSERT INTO core_automation_retention_cursor(id) VALUES(1);`;
const LIMIT=32;
const validTime=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const validRef=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const validCursor=r=>r&&(r.expires_at===null&&r.consent_ref===null||validTime(r.expires_at)&&validRef(r.consent_ref));
export function runLocalRetentionPage(db, now){
 return retentionPage(db,now,null);
}
// Evaluation of the scheduler release boundary only; caller must already hold
// the exact lease. Never claims a lease or runs automation tasks.
function validSchedulerCursor(text){
 if(text===null)return true;
 if(typeof text!=='string'||text.length>600)return false;
 try{const v=JSON.parse(text);return Array.isArray(v)&&v.length===4&&validTime(v[0])&&v.slice(1).every(validRef)&&JSON.stringify(v)===text;}catch{return false;}
}
export function runLocalFencedRetentionPage(db,now,options){
 const {generation,leaseId,leaseUntil,expectedCursor,nextCursor}=options??{};
 if(!validTime(now)||!validTime(leaseUntil)||leaseUntil!==now+90||!Number.isSafeInteger(generation)||generation<1||!validRef(leaseId)||!validSchedulerCursor(expectedCursor)||!validSchedulerCursor(nextCursor))throw Error('invalid_retention_lease');
 return retentionPage(db,now,{generation,leaseId,leaseUntil,expectedCursor,nextCursor});
}
function retentionPage(db, now,fence){
 if(!validTime(now)||now<86400)throw Error('invalid_retention_time');
 db.exec('BEGIN IMMEDIATE');
 try{
  const checkClock=()=>{
   const t=db.prepare('SELECT unixepoch() AS t').get().t;
   if(!validTime(t)||t<now||t>=fence.leaseUntil)throw Error('retention_lease_expired');
  };
  const exact='id=1 AND generation=? AND cursor_json IS ? AND lease_id IS ? AND lease_until IS ?';
  const leaseArgs=fence?[fence.generation,fence.expectedCursor,fence.leaseId,fence.leaseUntil]:[];
  if(fence){checkClock();if(!db.prepare('SELECT 1 AS ok FROM core_automation_tick_state WHERE '+exact).get(...leaseArgs))throw Error('retention_lease_conflict');}
  const old=db.prepare('SELECT expires_at,consent_ref FROM core_automation_retention_cursor WHERE id=1').get();
  if(!validCursor(old))throw Error('invalid_retention_cursor');
  const cursor=old.expires_at!==null,cutoff=now-86400;
  const rows=db.prepare(`SELECT expires_at,consent_ref FROM core_automation_consent_proposals INDEXED BY core_automation_proposal_expiry
   WHERE confirmed_at IS NULL AND expires_at<=?${cursor?' AND (expires_at,consent_ref)>(?,?)':''}
   ORDER BY expires_at,consent_ref LIMIT ?`).all(cutoff,...(cursor?[old.expires_at,old.consent_ref]:[]),LIMIT);
  if(rows.some(r=>!validTime(r.expires_at)||!validRef(r.consent_ref)))throw Error('invalid_retention_row');
  const removed=db.prepare(`DELETE FROM core_automation_consent_proposals AS p
   WHERE p.consent_ref IN (SELECT value FROM json_each(?)) AND p.confirmed_at IS NULL AND p.expires_at<=?
   AND NOT EXISTS (SELECT 1 FROM core_automation_consent_receipts r WHERE r.consent_ref=p.consent_ref)
   AND NOT EXISTS (SELECT 1 FROM core_automation_consents c WHERE c.user_id=p.user_id AND c.consent_ref=p.consent_ref)`).run(JSON.stringify(rows.map(r=>r.consent_ref)),cutoff).changes;
  const next=rows.length===LIMIT?rows.at(-1):{expires_at:null,consent_ref:null};
  const updated=db.prepare('UPDATE core_automation_retention_cursor SET expires_at=?,consent_ref=? WHERE id=1 AND expires_at IS ? AND consent_ref IS ?').run(next.expires_at,next.consent_ref,old.expires_at,old.consent_ref);
  if(fence){
   checkClock();
   const release=db.prepare('UPDATE core_automation_tick_state SET cursor_json=?,lease_id=NULL,lease_until=NULL WHERE '+exact+' AND unixepoch()>=? AND unixepoch()<?').run(fence.nextCursor,...leaseArgs,now,fence.leaseUntil);
   if(release.changes!==1||!db.prepare('SELECT 1 AS ok FROM core_automation_tick_state WHERE '+exact).get(fence.generation,fence.nextCursor,null,null))throw Error('retention_lease_conflict');
   checkClock();
  }
  const saved=db.prepare('SELECT expires_at,consent_ref FROM core_automation_retention_cursor WHERE id=1').get();
  if(updated.changes!==1||saved?.expires_at!==next.expires_at||saved?.consent_ref!==next.consent_ref)throw Error('retention_checkpoint_conflict');
  db.exec('COMMIT');
  return Object.freeze({scanned:rows.length,removed,continuation:next.expires_at!==null});
 }catch(error){db.exec('ROLLBACK');throw error;}
}
