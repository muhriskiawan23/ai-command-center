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
 if(!validTime(now)||now<86400)throw Error('invalid_retention_time');
 db.exec('BEGIN IMMEDIATE');
 try{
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
  const saved=db.prepare('SELECT expires_at,consent_ref FROM core_automation_retention_cursor WHERE id=1').get();
  if(updated.changes!==1||saved?.expires_at!==next.expires_at||saved?.consent_ref!==next.consent_ref)throw Error('retention_checkpoint_conflict');
  db.exec('COMMIT');
  return Object.freeze({scanned:rows.length,removed,continuation:next.expires_at!==null});
 }catch(error){db.exec('ROLLBACK');throw error;}
}
