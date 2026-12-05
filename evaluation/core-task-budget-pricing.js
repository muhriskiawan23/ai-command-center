// Offline trusted pricing snapshot. No live price or entitlement assertion.
import {createHash} from 'node:crypto';
export function createTaskBudgetPricing({rateVersion,rates}={}){
 if(typeof rateVersion!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(rateVersion)||!Array.isArray(rates)||rates.length!==2||!rates.every(x=>typeof x==='bigint'&&x>=0n&&x<=BigInt(Number.MAX_SAFE_INTEGER)))throw Error('invalid_task_budget_pricing');
 const [input,output]=rates;
 return Object.freeze({rateVersion,input,output,digest(binding){
  if(typeof binding!=='string'||!/^[a-f0-9]{64}$/.test(binding))throw Error('invalid_pricing_binding');
  return createHash('sha256').update(JSON.stringify(['core-task-pricing-v1',binding,rateVersion,input.toString(),output.toString()])).digest('hex');
 }});
}
