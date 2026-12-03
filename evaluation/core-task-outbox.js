// Offline SQLite prototype: one ordered synthetic consumer per task.
// No publishing or real receipt verification. Authenticate scope independently.
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const where='user_id=? AND workspace_id=? AND task_id=?';
function keys(s){
  if(!s||![s.userId,s.workspaceId,s.taskId].every(id))throw Error('invalid_scope');
  return [s.userId,s.workspaceId,s.taskId];
}
export function createTaskOutbox(db){
  if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const value=fn();db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  return Object.freeze({
    pending(s,limit=32){
      const scope=keys(s);
      if(!Number.isSafeInteger(limit)||limit<1||limit>64)throw Error('invalid_limit');
      return Object.freeze(db.prepare('SELECT revision FROM core_task_outbox WHERE '+where+' AND receipt_ref IS NULL ORDER BY revision LIMIT ?').all(...scope,limit)
        .map(row=>Object.freeze({version:1,kind:'task.state_changed',taskId:s.taskId,revision:row.revision})));
    },
    acknowledgeSynthetic(s,revision,receiptRef){
      const scope=keys(s);
      if(!Number.isSafeInteger(revision)||revision<1||revision>512||!id(receiptRef))throw Error('invalid_ack');
      return transaction(()=>{
        const row=db.prepare('SELECT receipt_ref FROM core_task_outbox WHERE '+where+' AND revision=?').get(...scope,revision);
        if(!row)throw Error('outbox_not_found');
        if(row.receipt_ref!==null){if(row.receipt_ref!==receiptRef)throw Error('receipt_conflict');return false;}
        const first=db.prepare('SELECT min(revision) AS revision FROM core_task_outbox WHERE '+where+' AND receipt_ref IS NULL').get(...scope);
        if(first.revision!==revision)throw Error('out_of_order');
        const result=db.prepare('UPDATE core_task_outbox SET receipt_ref=? WHERE '+where+' AND revision=? AND receipt_ref IS NULL').run(receiptRef,...scope,revision);
        if(result.changes!==1)throw Error('ack_conflict');
        return true;
      });
    }
  });
}
