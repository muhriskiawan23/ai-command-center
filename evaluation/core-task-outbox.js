// Offline SQLite prototype: one ordered synthetic consumer per task.
// No publishing or real receipt verification. Authenticate scope independently.
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const where='user_id=? AND workspace_id=? AND task_id=?';
function keys(s){
  if(!s||![s.userId,s.workspaceId,s.taskId].every(id))throw Error('invalid_scope');
  return [s.userId,s.workspaceId,s.taskId];
}
// The journal, events and outbox must describe the same contiguous history.
// Acknowledged rows must form a prefix. Check inside the same transaction
// as the acknowledgement; never silently skip a missing event or outbox row.
function assertHistory(db,scope){
  const journal=db.prepare('SELECT revision FROM core_task_journals WHERE '+where).get(...scope);
  const events=db.prepare('SELECT revision FROM core_task_events WHERE '+where+' ORDER BY revision LIMIT 513').all(...scope);
  const rows=db.prepare('SELECT revision,receipt_ref FROM core_task_outbox WHERE '+where+' ORDER BY revision LIMIT 513').all(...scope);
  if(!journal&&!events.length&&!rows.length)return rows;
  if(!Number.isSafeInteger(journal?.revision)||journal.revision<0||journal.revision>512||events.length!==journal.revision||rows.length!==journal.revision)throw Error('outbox_inconsistent');
  let pending=false;
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(events[i].revision!==i+1||row.revision!==i+1)throw Error('outbox_inconsistent');
    if(row.receipt_ref===null)pending=true;
    else if(pending||!id(row.receipt_ref))throw Error('outbox_inconsistent');
  }
  return rows;
}
// Trusted writer must call both checks within its existing write transaction.
export function captureTaskOutboxAppend(db,s,expectedRevision){
  const scope=keys(s),before=assertHistory(db,scope);
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=512||before.length!==expectedRevision)throw Error('outbox_append_conflict');
  return (eventId,eventJson)=>{
    const after=assertHistory(db,scope);
    const revision=expectedRevision+1;
    const row=db.prepare('SELECT event_id,event_json FROM core_task_events WHERE '+where+' AND revision=?').get(...scope,revision);
    if(after.length!==revision||after[revision-1]?.receipt_ref!==null||row?.event_id!==eventId||row.event_json!==eventJson||before.some((r,i)=>r.revision!==after[i].revision||r.receipt_ref!==after[i].receipt_ref))throw Error('outbox_append_conflict');
  };
}
export function assertEmptyTaskOutbox(db,s){
  const scope=keys(s);
  if(db.prepare('SELECT revision FROM core_task_journals WHERE '+where).get(...scope)?.revision!==0||assertHistory(db,scope).length!==0)throw Error('outbox_append_conflict');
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
      return transaction(()=>Object.freeze(assertHistory(db,scope).filter(row=>row.receipt_ref===null).slice(0,limit)
        .map(row=>Object.freeze({version:1,kind:'task.state_changed',taskId:scope[2],revision:row.revision}))));
    },
    acknowledgeSynthetic(s,revision,receiptRef){
      const scope=keys(s);
      if(!Number.isSafeInteger(revision)||revision<1||revision>512||!id(receiptRef))throw Error('invalid_ack');
      return transaction(()=>{
        const rows=assertHistory(db,scope);
        const row=rows.find(r=>r.revision===revision);
        if(!row)throw Error('outbox_not_found');
        if(row.receipt_ref!==null){if(row.receipt_ref!==receiptRef)throw Error('receipt_conflict');return false;}
        const first=rows.find(r=>r.receipt_ref===null);
        if(first.revision!==revision)throw Error('out_of_order');
        const result=db.prepare('UPDATE core_task_outbox SET receipt_ref=? WHERE '+where+' AND revision=? AND receipt_ref IS NULL').run(receiptRef,...scope,revision);
        if(result.changes!==1)throw Error('ack_conflict');
        const after=assertHistory(db,scope);
        if(after.length!==rows.length||after.some((r,i)=>r.revision!==rows[i].revision||r.receipt_ref!==(r.revision===revision?receiptRef:rows[i].receipt_ref)))throw Error('ack_conflict');
        return true;
      });
    }
  });
}
