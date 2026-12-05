// Offline single-consumer projection. No external dispatch or authorization.
// The caller must authenticate scope. Do not mix with acknowledgeSynthetic.
import {inspectTaskDeliveryRecovery} from './core-task-recovery.js';
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const where = 'user_id=? AND workspace_id=? AND task_id=?';
const types = new Set(['start','finish','wait_for_approval','approval_observed','cancel_requested']);
function keys(s) {
  if (!s || ![s.userId,s.workspaceId,s.taskId].every(id)) throw Error('invalid_scope');
  return [s.userId,s.workspaceId,s.taskId];
}
export function createTaskInbox(db) {
  if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
  function projection(k) {
    return db.prepare('SELECT revision,event_type FROM core_task_projection WHERE '+where).get(...k);
  }
  return Object.freeze({
    read(s) {
      const p=projection(keys(s));
      return p?Object.freeze({revision:p.revision,eventType:p.event_type}):null;
    },
    consume(s,revision,{expectedJournalRevision=null}={}) {
      const k=keys(s);
      if(!Number.isSafeInteger(revision)||revision<1||revision>512)throw Error('invalid_revision');
      if(expectedJournalRevision!==null&&(!Number.isSafeInteger(expectedJournalRevision)||expectedJournalRevision<revision||expectedJournalRevision>512))throw Error('invalid_journal_revision');
      db.exec('BEGIN IMMEDIATE');
      try {
        // Fence the recovery caller's audited journal head inside the same
        // transaction as projection and acknowledgement, not before the lock.
        const audit=()=>{
          const delivery=inspectTaskDeliveryRecovery(db,s);
          if(delivery.status==='reconciliation_required')throw Error('projection_reconciliation_required');
          if(delivery.journalRevision!==expectedJournalRevision)throw Error('stale_revision');
          return delivery;
        };
        if(expectedJournalRevision!==null){
          const head=db.prepare('SELECT revision FROM core_task_journals WHERE '+where).get(...k);
          if(head?.revision!==expectedJournalRevision)throw Error('stale_revision');
          audit();
        }
        const row=db.prepare('SELECT receipt_ref FROM core_task_outbox WHERE '+where+' AND revision=?').get(...k,revision);
        if(!row)throw Error('outbox_not_found');
        const seen=db.prepare('SELECT revision FROM core_task_inbox WHERE '+where+' AND revision=?').get(...k,revision);
        const p=projection(k),receipt='inbox-v1:'+revision;
        const n=db.prepare('SELECT count(*) AS n FROM core_task_inbox WHERE '+where).get(...k).n;
        if(n!==(p?.revision??0))throw Error('projection_inconsistent');
        if(seen) {
          if(row.receipt_ref!==receipt||!p||p.revision<revision)throw Error('projection_inconsistent');
          db.exec('COMMIT');return false;
        }
        if(row.receipt_ref!==null)throw Error('unverified_ack');
        if(revision!==(p?.revision??0)+1)throw Error('out_of_order');
        const event=db.prepare('SELECT event_json FROM core_task_events WHERE '+where+' AND revision=?').get(...k,revision);
        const data=JSON.parse(event?.event_json??'null');
        if(!data||data.taskId!==s.taskId||data.expectedRevision!==revision-1||!types.has(data.type))throw Error('invalid_event');
        db.prepare('INSERT INTO core_task_inbox VALUES (?,?,?,?)').run(...k,revision);
        db.prepare('INSERT INTO core_task_projection VALUES (?,?,?,?,?) ON CONFLICT(user_id,workspace_id,task_id) DO UPDATE SET revision=excluded.revision,event_type=excluded.event_type').run(...k,revision,data.type);
        const result=db.prepare('UPDATE core_task_outbox SET receipt_ref=? WHERE '+where+' AND revision=? AND receipt_ref IS NULL').run(receipt,...k,revision);
        if(result.changes!==1)throw Error('ack_conflict');
        if(expectedJournalRevision!==null&&audit().projectedRevision!==revision)throw Error('projection_reconciliation_required');
        db.exec('COMMIT');return true;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }
  });
}
