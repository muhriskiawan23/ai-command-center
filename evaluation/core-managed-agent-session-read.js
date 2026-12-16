// Offline owner-read rehearsal; no dispatch, ledger writes, settlement or public route.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const session=x=>typeof x==='string'&&/^sess_[A-Za-z0-9_-]{1,200}$/.test(x);
export async function managedSessionAcceptanceDigest({proposalDigest,operationKey,requestDigest,sessionId}={}){
 if(![proposalDigest,operationKey,requestDigest].every(hex)||!session(sessionId))throw Error('managed_agent_binding_invalid');
 const bytes=new TextEncoder().encode(JSON.stringify(['managed-session-acceptance-v1',proposalDigest,operationKey,requestDigest,sessionId]));
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
export function createManagedSessionReadGuard(db,{auth,scope,now=()=>Math.floor(Date.now()/1000)}={}){
 // Identity must come from an authenticated server-side session, never a request body.
 const userId=auth?.session?.id,sessionHash=auth?.sessionHash;
 const {workspaceId,taskId,runId}=scope??{};
 return async function authorizeRead(input){
  try{
   if(!input||typeof input!=='object'||Array.isArray(input))return false;
   const {sessionId,operationKey,turnId}=input;
   if(![userId,workspaceId,taskId,runId].every(id)||!hex(sessionHash)||!session(sessionId)||!hex(operationKey)||(turnId!==undefined&&(typeof turnId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(turnId))))return false;
   // An explicit turn read requires the immutable root pin; discovery is session-scoped.
   const t=now();if(!Number.isSafeInteger(t)||t<0)return false;
   const r=await db.prepare(`SELECT b.request_digest,b.acceptance_digest,c.proposal_digest
    FROM core_managed_agent_session_bindings b
    JOIN core_agent_external_claims c USING(user_id,workspace_id,task_id,run_id)
    JOIN core_task_journals j USING(user_id,workspace_id,task_id)
    WHERE b.user_id=? AND b.workspace_id=? AND b.task_id=? AND b.run_id=?
    AND b.session_id=? AND b.operation_key=? AND c.adapter_id='openai-managed-session-v1'
    AND c.accepted_at IS NOT NULL AND c.acceptance_digest=b.acceptance_digest
    AND EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=b.user_id AND s.token_hash=? AND s.expires_at>?)
    ${turnId===undefined?'':`AND EXISTS(SELECT 1 FROM core_managed_agent_root_turns r WHERE r.user_id=b.user_id AND r.workspace_id=b.workspace_id AND r.task_id=b.task_id AND r.run_id=b.run_id AND r.session_id=b.session_id AND r.acceptance_digest=b.acceptance_digest AND r.turn_id=?)`}`)
    .bind(userId,workspaceId,taskId,runId,sessionId,operationKey,sessionHash,t,...(turnId===undefined?[]:[turnId])).all();
   if(r?.success!==true||!Array.isArray(r.results)||r.results.length!==1)return false;
   const row=r.results[0];
   return row.acceptance_digest===await managedSessionAcceptanceDigest({proposalDigest:row.proposal_digest,operationKey,requestDigest:row.request_digest,sessionId});
  }catch{return false;}
 };
}
