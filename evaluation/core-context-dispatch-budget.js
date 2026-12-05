// Offline readiness proof: existing reservation and every counter must still be held.
import {createHash} from 'node:crypto';
import {calculateProviderCostMicroUsd,parseUsdMicro} from '../src/credit-metering.js';
import {providerPoolPlan,accountPoolPlan} from '../src/provider-budget-pools.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {assertJournalBudgetQuote} from './core-budget-journal-policy.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
const deny=()=>{throw Error('context_budget_unavailable');};
export function createContextDispatchBudget(db,{budgetEnv,rateVersion,rates}={}){
 const env=Object.freeze({...budgetEnv,DB:undefined}),pricing=createTaskBudgetPricing({rateVersion,rates});
 const total=Number(parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT));
 const pools=providerPoolPlan(env,'luna',total),account=pools&&accountPoolPlan(env,'luna','user',pools.user);
 if(!account||total<1||env.BOR_TEXT_PROVIDER_POOLS_ENABLED!=='true'||env.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED!=='true'||typeof env.USAGE_SALT!=='string'||!env.USAGE_SALT)deny();
 return (b,state,now,inputTokens)=>{
  const keys=[b.scope.userId,b.scope.workspaceId,b.scope.taskId];
  const c=db.prepare('SELECT * FROM core_task_budget_reservations WHERE user_id=? AND workspace_id=? AND task_id=?').get(...keys);
  if(!c||hash(c)!==b.reservationDigest||c.rate_version!==pricing.rateVersion||pricing.digest(c.binding_digest)!==c.pricing_digest||c.day!==new Date(now).toISOString().slice(0,10))deny();
  const units=c.reserved_micro_usd,cost=assertJournalBudgetQuote(db,keys,state,b.stepId,units);
  if(cost===undefined||!Number.isSafeInteger(inputTokens)||inputTokens<1||inputTokens>b.inputBound)deny();
  const upper=calculateProviderCostMicroUsd({inputTokens:b.inputBound,outputTokens:b.outputBound,inputRateMicroUsdPerMillion:pricing.input,outputRateMicroUsdPerMillion:pricing.output});
  if(upper<1n||upper>BigInt(units))deny();
  const counters=[global,pool,pool+':account:'+hash([c.day,'user:'+b.scope.userId,env.USAGE_SALT])],prefix=global+':receipt:v2:';
  const marker=c.receipt_marker,nonce=typeof marker==='string'&&marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
  if(!nonce||marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',c.day,counters,units,nonce[1]]))deny();
  const caps=[total,pools.user,account.account,units],read=db.prepare('SELECT units,typeof(units) kind FROM daily_usage WHERE day=? AND subject=?');
  for(const [i,key] of [...counters,marker].entries()){
   const r=read.get(c.day,key);
   if(r?.kind!=='integer'||!Number.isSafeInteger(r.units)||r.units<units||r.units>caps[i]||(i===3&&r.units!==units))deny();
  }
  return Object.freeze({reservedMicroUsd:units,upperMicroUsd:Number(upper),rateVersion:pricing.rateVersion});
 };
}
