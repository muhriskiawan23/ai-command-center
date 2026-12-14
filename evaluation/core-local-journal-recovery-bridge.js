// Offline composition against the real SQLite journal and dispatch receipt
// readers. Not a Worker route, live migration, settlement or execution API.
import {createLocalBudgetRecovery} from './core-local-budget-recovery.js';
import {createLocalOpenAIDispatchReceipts} from './core-local-openai-dispatch.js';
import {createScopedOpenAIRecoveryEvidence} from './core-scoped-openai-recovery.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const projectId=x=>typeof x==='string'&&/^proj_[A-Za-z0-9_-]{1,123}$/.test(x);
const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});

export function createLocalJournalRecoveryBridge(db,env,{usageSalt,authenticateSession,fetchImpl}={}){
 if(typeof usageSalt!=='string'||!usageSalt||typeof authenticateSession!=='function')throw Error('recovery_bridge_config_required');
 return Object.freeze({async inspectStoppingProvider(session,target){
  const scope=Object.freeze({userId:session?.id,workspaceId:target?.workspaceId,taskId:target?.taskId});
  const expectedRevision=target?.expectedRevision,projectRef=env?.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID;
  const key=env?.BOR_CORE_OPENAI_RECOVERY_READ_KEY;
  const enabled=()=>env?.BOR_CORE_OPENAI_RECOVERY_READ_ENABLED==='true'&&env.BOR_CORE_OPENAI_RECOVERY_PROJECT_ID===projectRef&&env.BOR_CORE_OPENAI_RECOVERY_READ_KEY===key;
  if(!enabled()||!projectId(projectRef)||typeof key!=='string'||!key||!Object.values(scope).every(id)||
     !Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>512)return unavailable();
  const fixedSession=Object.freeze({id:scope.userId});
  const fixedTarget=Object.freeze({workspaceId:scope.workspaceId,taskId:scope.taskId,expectedRevision});
  const authTarget=Object.freeze({...scope,expectedRevision});
  let denied=false;
  // Caller must bind this hook to the actual authenticated request/session,
  // not merely echo the supplied owner id. Revocation is sticky per inspection.
  const authenticateScope=async candidate=>{
   if(denied)return false;
   try{
    if(enabled()&&Object.keys(scope).every(k=>candidate?.[k]===scope[k])&&await authenticateSession(authTarget)===true&&enabled())return true;
   }catch{}
   denied=true;return false;
  };
  try{
   if(!await authenticateScope(scope))return unavailable();
   const receipts=createLocalOpenAIDispatchReceipts(db,{projectRef});
   const providerEvidence=createScopedOpenAIRecoveryEvidence(env,{authenticateScope,fetchImpl,
    readDispatchReceipt:binding=>{
     // Context-bound dispatches need their separate context-aware evidence
     // path; do not let the generic reader bypass context verification.
     if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='core_model_context_grants'").get()&&
        db.prepare('SELECT 1 FROM core_model_context_grants WHERE operation_key=?').get(binding.operationKey))return null;
     return receipts.readDispatchReceipt(binding);
    }});
   const recovery=createLocalBudgetRecovery(db,{usageSalt,providerEvidence});
   const result=await recovery.inspectStoppingProvider(fixedSession,fixedTarget);
   // The last authorization is inside the evidence inspection, before the
   // outer journal snapshot comparison. No asynchronous policy call follows it.
   return denied||!enabled()?unavailable():result;
  }catch{return unavailable();}
 }});
}
