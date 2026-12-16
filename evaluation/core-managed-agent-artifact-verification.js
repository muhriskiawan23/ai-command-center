// Offline content verification only. A trusted, bounded storage reader must
// enforce ownership and maxBytes at the source; no provider client or public route.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const MAX_BYTES=1024*1024;
export async function verifySyntheticManagedArtifact(db,{auth,scope,operationKey,ref,readBytes,maxBytes=MAX_BYTES,clock=Date.now}={}){
 const keys=[auth?.session?.id,scope?.workspaceId,scope?.taskId,scope?.runId];
 if(!keys.every(id)||!hex(auth?.sessionHash)||!hex(operationKey)||!id(ref?.artifactId)||!hex(ref?.digest)||
 typeof readBytes!=='function'||typeof clock!=='function'||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES)return null;
 const [userId,workspaceId,taskId,runId]=keys,token=auth.sessionHash,artifactId=ref.artifactId,digest=ref.digest;
 const query=db.prepare(`SELECT b.session_id,r.turn_id,b.request_digest,b.acceptance_digest,c.proposal_digest,o.observed_at,j.revision
 FROM core_managed_agent_terminal_observations o
 JOIN core_managed_agent_root_turns r USING(user_id,workspace_id,task_id,run_id)
 JOIN core_managed_agent_session_bindings b USING(user_id,workspace_id,task_id,run_id)
 JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
 JOIN core_managed_agent_dispatch_intents i USING(user_id,workspace_id,task_id,run_id)
 JOIN core_task_journals j USING(user_id,workspace_id,task_id)
 WHERE o.user_id=? AND o.workspace_id=? AND o.task_id=? AND o.run_id=?
 AND b.operation_key=? AND i.operation_key=b.operation_key AND i.request_digest=b.request_digest
 AND o.terminal_status='completed' AND o.session_id=b.session_id AND r.session_id=b.session_id AND o.turn_id=r.turn_id
 AND o.acceptance_digest=b.acceptance_digest AND r.acceptance_digest=b.acceptance_digest AND c.acceptance_digest=b.acceptance_digest
 AND c.adapter_id='openai-managed-session-v1' AND c.accepted_at IS NOT NULL AND c.accepted_at<=r.observed_at AND r.observed_at<=o.observed_at
 AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=b.user_id AND s.token_hash=? AND s.expires_at>?)`);
 const lookup=()=>{
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0)return null;
  const r=query.get(...keys,operationKey,token,Math.floor(now/1000));
  if(!r||r.observed_at>now||r.acceptance_digest!==createHash('sha256').update(JSON.stringify(['managed-session-acceptance-v1',r.proposal_digest,operationKey,r.request_digest,r.session_id])).digest('hex'))return null;
  return r;
 };
 try{
  const before=lookup();if(!before)return null;
  const bytes=await readBytes(Object.freeze({userId,workspaceId,taskId,runId,operationKey,sessionId:before.session_id,turnId:before.turn_id,artifactId,maxBytes}));
  if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>maxBytes)return null;
  const snapshot=Buffer.from(bytes);
  if(createHash('sha256').update(snapshot).digest('hex')!==digest)return null;
  const after=lookup();
  if(!after||JSON.stringify(after)!==JSON.stringify(before))return null;
  return Object.freeze({artifactId,digest,byteLength:snapshot.byteLength,contentVerified:true,producerTaskId:taskId,producerRunId:runId,producerRevision:after.revision,terminalObservedAt:after.observed_at,authorization:'not_granted'});
 }catch{return null;}
}
