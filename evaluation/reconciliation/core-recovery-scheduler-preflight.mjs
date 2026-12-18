// Default-off isolated recovery scheduler preflight; no task execution or ledger writes.
export const CRON="2,12,22,32,42,52 * * * *";
export async function runRecoveryPreflight(env){
 const app=env?.BOR_CORE_RECOVERY_QA_APP,ledger=env?.BOR_CORE_RECOVERY_QA_LEDGER,fixture=env?.BOR_CORE_RECOVERY_QA_FIXTURE_ID;
 if(env?.BOR_CORE_RECOVERY_SCHEDULER_MODE!=='isolated-preflight-v1'||env.BOR_CORE_RECOVERY_SCHEDULER_ENABLED!=='true')return 'disabled';
 if(typeof fixture!=='string'||!/^[a-f0-9]{64}$/.test(fixture)||!app?.prepare||!ledger?.prepare||app===ledger||app===env.DB||ledger===env.DB||app===env.DANA_COMMERCIAL_DB||ledger===env.DANA_COMMERCIAL_DB)return 'binding_unavailable';
 try{
  const [a,b]=await Promise.all([app.prepare('SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1').first(),ledger.prepare('SELECT fixture_id FROM bor_native_commercial_fixture WHERE id=1').first()]);
  if(a?.fixture_id!==fixture||b?.fixture_id!==fixture)return 'binding_unavailable';
  const identity=await ledger.prepare('SELECT service,schema_version FROM bor_commercial_identity WHERE id=1').first();
  if(identity?.service!=='bor-dana-commercial-v1'||identity.schema_version!==1)return 'binding_unavailable';
  return 'isolated_identity_verified';
 }catch{return 'binding_unavailable';}
}
export function maybeHandleRecoveryScheduled(event,env,ctx){
 if(event?.cron!==CRON)return false;
 if(env?.BOR_CORE_RECOVERY_SCHEDULER_MODE==='isolated-preflight-v1'&&env.BOR_CORE_RECOVERY_SCHEDULER_ENABLED==='true'&&typeof ctx?.waitUntil==='function'){
  ctx.waitUntil(runRecoveryPreflight(env));
 }
 return true;
}
