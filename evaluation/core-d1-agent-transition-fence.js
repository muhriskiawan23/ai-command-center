// Offline D1 transition guard: exact journal and outbox snapshots, including
// same-revision edits. No dispatch, authorization or budget release.
const where='user_id=? AND workspace_id=? AND task_id=?';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function createAgentTransitionFence(db,keys,head,events,outbox){
 const rev=head?.revision,plan=head?.plan_json;
 if(!Array.isArray(keys)||keys.length!==3||!keys.every(id)||!Number.isSafeInteger(rev)||rev<0||rev>=512||
    typeof plan!=='string'||plan.length>65536||!Array.isArray(events)||!Array.isArray(outbox)||events.length!==rev||outbox.length!==rev)
  throw Error('agent_transition_snapshot_invalid');
 let pending=false;
 for(let i=0;i<rev;i++){
  const e=events[i],o=outbox[i];
  if(e?.revision!==i+1||!id(e.event_id)||typeof e.event_json!=='string'||e.event_json.length>4096||o?.revision!==i+1)
   throw Error('agent_transition_snapshot_invalid');
  if(o.receipt_ref===null)pending=true;
  else if(pending||!id(o.receipt_ref))throw Error('agent_transition_snapshot_invalid');
 }
 const oldEvents=events.map(e=>[e.revision,e.event_id,e.event_json]);
 const oldOutbox=outbox.map(o=>[o.revision,o.receipt_ref]);
 const scope=[...keys];
 const fence=(sql,...args)=>db.prepare("SELECT json(CASE WHEN EXISTS ("+sql+") THEN 'null' ELSE 'agent transition changed' END)").bind(...args);
 function exact(table,cols,rows){
  const equality=cols.map((c,i)=>'r.'+c+" IS json_extract(s.value,'$["+i+"]')").join(' AND ');
  return fence('SELECT 1 WHERE (SELECT count(*) FROM '+table+' WHERE '+where+')=? AND NOT EXISTS (SELECT 1 FROM json_each(?) s WHERE NOT EXISTS (SELECT 1 FROM '+table+' r WHERE '+where+' AND '+equality+'))',...scope,rows.length,JSON.stringify(rows),...scope);
 }
 function guard(revision,history,projection){
  return [fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=? AND plan_json=?',...scope,revision,plan),
   exact('core_task_events',['revision','event_id','event_json'],history),
   exact('core_task_outbox',['revision','receipt_ref'],projection)];
 }
 return Object.freeze({before:()=>guard(rev,oldEvents,oldOutbox),after(eventId,event){
  if(!id(eventId)||event?.taskId!==scope[2]||event.expectedRevision!==rev||!['start','cancel_requested','finish'].includes(event.type))
   throw Error('agent_transition_event_invalid');
  const encoded=JSON.stringify(event);
  if(encoded.length>4096)throw Error('agent_transition_event_invalid');
  return guard(rev+1,[...oldEvents,[rev+1,eventId,encoded]],[...oldOutbox,[rev+1,null]]);
 }});
}
