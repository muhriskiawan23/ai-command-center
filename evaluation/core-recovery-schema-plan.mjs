// Offline rehearsal only. Do not register this SQL in Wrangler or apply remotely.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const sources=Object.freeze({
 'core-task-journal.sql':'425009cd5e1a63582d0cc601fef549e0c4e7c414',
 'core-task-budget-reservation.sql':'dcc98190425c58f6051466e5338ba6d24769f1dc',
 'core-local-openai-dispatch.sql':'a71a6b49eeff2689073830c07962c3db74878a16',
 'core-model-context.sql':'bd3a4762a92716e55e4ffa85b81ba28cde942969'
});
export function buildRecoverySchemaRehearsal(){
 const parts=Object.fromEntries(Object.entries(sources).map(([file,expected])=>{
  const bytes=readFileSync(new URL(file,import.meta.url));
  const actual=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if(actual!==expected)throw Error('recovery_schema_source_changed:'+file);
  return [file,bytes.toString('utf8')];
 }));
 const journal=parts['core-task-journal.sql'];
 const start=journal.indexOf('CREATE TABLE core_task_budget_policies (');
 if(start<0)throw Error('recovery_schema_policy_missing');
 // Existing V3 staging already has journal/event/Forge tables. Only rehearse
 // the additive policy and complete reservation/dispatch/context dependency set.
 // Refuse pre-existing objects rather than silently accepting a partial schema.
 return [journal.slice(start),parts['core-task-budget-reservation.sql'],parts['core-local-openai-dispatch.sql'],parts['core-model-context.sql']].join('\n').replaceAll('CREATE TABLE IF NOT EXISTS ','CREATE TABLE ');
}
