// Server-internal adapter. Not registered with the Worker or exposed as a route.
// authenticateSession must revalidate the actual request-bound session, not
// merely compare a caller-supplied user ID. Keep disabled until acceptance gates.
import {createRecoverySessionBoundary} from './task-recovery-session.js';
import {createRecoveryInspection} from './task-recovery-inspection.js';
import {readD1RecoverySnapshot} from './task-recovery-snapshot.js';
import {createOpenAIRecoveryReader} from './openai-recovery-reader.js';
import {normalizeTextUsageReceipt} from '../provider-usage-receipt.js';

export function createD1RecoveryRuntime(db,env,{usageSalt,authenticateSession,fetchImpl}={}){
 if(typeof usageSalt!=='string'||!usageSalt||!db?.prepare)throw Error('recovery_runtime_config_required');
 return createRecoveryInspection(env,{
  authenticateSession,
  readSnapshot:(scope,options)=>readD1RecoverySnapshot(db,scope,{...options,usageSalt}),
  createReader:({authorizeLookup})=>createOpenAIRecoveryReader(env,{authorizeLookup,fetchImpl}),
  normalizeUsage:normalizeTextUsageReceipt
 });
}

// Preferred request-bound entrypoint for a future authenticated server route.
// Not registered with the Worker. No client-supplied identity or auth hook.
export function createRequestBoundD1RecoveryRuntime(db,env,{usageSalt,fetchImpl,now,admit=()=>true,authorizeOwner=()=>true}={}){
 if(typeof usageSalt!=='string'||!usageSalt||!db?.prepare)throw Error('recovery_runtime_config_required');
 const inspect=createRecoverySessionBoundary(db,{now});
 const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});
 return Object.freeze({async inspectRequest(request,target){
  if(env?.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED!=='true')return unavailable();
  return inspect(request,target,async(session,scope,authenticateSession)=>{
   if(authorizeOwner(session.id)!==true||await admit(session.id)!==true||authorizeOwner(session.id)!==true)return unavailable();
   const authorize=async candidate=>authorizeOwner(session.id)===true&&await authenticateSession(candidate)&&authorizeOwner(session.id)===true;
   return createD1RecoveryRuntime(db,env,{usageSalt,authenticateSession:authorize,fetchImpl}).inspectStoppingProvider(session,scope);
  });
 }});
}
