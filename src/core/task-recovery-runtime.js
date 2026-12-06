// Server-internal adapter. Not registered with the Worker or exposed as a route.
// authenticateSession must revalidate the actual request-bound session, not
// merely compare a caller-supplied user ID. Keep disabled until acceptance gates.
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
