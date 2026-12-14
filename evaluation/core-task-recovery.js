// Offline read-only recovery audit. No replay, dispatch or authorization.
// Caller authenticates scope. One SQL statement provides a consistent snapshot.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const types=new Set(['start','finish','wait_for_approval','approval_observed','cancel_requested']);
export function inspectTaskDeliveryRecovery(db,s){
  if(!s||![s.userId,s.workspaceId,s.taskId].every(id))throw Error('invalid_scope');
  const rows=db.prepare(`SELECT j.revision AS head,e.revision AS event_revision,e.event_json,
    o.revision AS outbox_revision,o.receipt_ref,i.revision AS inbox_revision,
    p.revision AS projected_revision,p.event_type AS projected_type
    FROM core_task_journals j
    LEFT JOIN core_task_events e USING(user_id,workspace_id,task_id)
    LEFT JOIN core_task_outbox o ON o.user_id=e.user_id AND o.workspace_id=e.workspace_id AND o.task_id=e.task_id AND o.revision=e.revision
    LEFT JOIN core_task_inbox i ON i.user_id=e.user_id AND i.workspace_id=e.workspace_id AND i.task_id=e.task_id AND i.revision=e.revision
    LEFT JOIN core_task_projection p ON p.user_id=j.user_id AND p.workspace_id=j.workspace_id AND p.task_id=j.task_id
    WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=? ORDER BY e.revision LIMIT 513`).all(s.userId,s.workspaceId,s.taskId);
  if(!rows.length)throw Error('journal_not_found');
  const {head,projected_revision:p,projected_type:pt}=rows[0], projected=p??0;
  const fail=()=>Object.freeze({status:'reconciliation_required',pendingRevisions:Object.freeze([])});
  if(!Number.isSafeInteger(head)||head<0||head>512||!Number.isSafeInteger(projected)||projected<0||projected>head||
    (p!==null&&p<1)||rows.length!==Math.max(1,head))return fail();
  const pending=[];
  if(head===0&&(rows[0].event_revision!==null||p!==null))return fail();
  for(let index=0;index<head;index++){
    const r=rows[index],rev=index+1;
    if(r.event_revision!==rev||r.outbox_revision!==rev)return fail();
    let event;try{event=JSON.parse(r.event_json);}catch{return fail();}
    if(!event||event.taskId!==s.taskId||event.expectedRevision!==index||!types.has(event.type))return fail();
    if(rev<=projected){
      if(r.inbox_revision!==rev||r.receipt_ref!=='inbox-v1:'+rev||(rev===projected&&pt!==event.type))return fail();
    }else{
      if(r.inbox_revision!==null||r.receipt_ref!==null)return fail();
      pending.push(rev);
    }
  }
  return Object.freeze({status:pending.length?'projection_pending':'projection_current',journalRevision:head,projectedRevision:projected,pendingRevisions:Object.freeze(pending)});
}
