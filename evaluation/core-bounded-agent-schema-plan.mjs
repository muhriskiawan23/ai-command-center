// Offline candidate schema assembly only. Never apply this output to a remote D1.
// The candidate is not a production migration or release authorization.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const pins=Object.freeze({
  "core-task-journal.sql": "425009cd5e1a63582d0cc601fef549e0c4e7c414",
  "core-agent-effect.sql": "9865d852b537a18bcb0fb2fa119b121a52791597",
  "core-agent-external-claims.sql": "456b6863ffee4b8e355b9ad079d8da36eed3336f",
  "core-task-budget-reservation.sql": "dcc98190425c58f6051466e5338ba6d24769f1dc",
  "core-agent-budget-bindings.sql": "5707f788ad8a079c14b8374e6fc0f0ce138d9b00",
  "core-agent-response-pins.sql": "990181c959d88a417bc71cd94f5d255ebd7819eb",
  "core-agent-commercial-coordination.sql": "6f84df5d9b1527a77ce729e59c9d8da4ad0bc546",
  "reconciliation/core-agent-commercial-no-replace.sql": "7412f97b28555f895aa9c73392fc990be5c8c81f",
  "reconciliation/core-agent-budget-binding-no-replace.sql": "c11ef1839ab2102eeb5d054177c167c2173c7a9c",
  "reconciliation/core-agent-response-claim-no-replace.sql": "51df1770fdc237d6c0b3d26c9b371db9327a6166"
});
export function planBoundedAgentSchema(parts,objects){
 const required=["users","sessions","daily_usage","core_workspaces","core_tasks","core_task_journals","core_task_events","core_task_outbox","core_action_approvals"];
 if(!Array.isArray(objects)||objects.some(x=>!x||typeof x.name!=="string"||!["table","trigger","index","view"].includes(x.type)))throw Error("invalid_schema_inventory");
 const names=new Set(objects.map(x=>x.name.toLowerCase()));
 if(names.size!==objects.length)throw Error("ambiguous_schema_inventory");
 const tables=new Set(objects.filter(x=>x.type==="table").map(x=>x.name));
 const missing=required.filter(x=>!tables.has(x));
 if(missing.length)throw Error("missing_base_tables:"+missing.join(","));
 const journal=parts["core-task-journal.sql"];
 const start=journal.indexOf("CREATE TABLE core_task_budget_policies (");
 if(start<0)throw Error("missing_policy_schema");
 const sql=[journal.slice(start),...Object.entries(parts).filter(([name])=>name!=="core-task-journal.sql").map(([,value])=>value)].join("\n").replaceAll("CREATE TABLE IF NOT EXISTS ","CREATE TABLE ");
 const clean=sql.replace(/^--.*$/gm,"");
 const created=Array.from(clean.matchAll(/\bCREATE\s+(TABLE|INDEX|TRIGGER|VIEW)\s+([a-z_][a-z_0-9]*)/gi),m=>({type:m[1].toLowerCase(),name:m[2]}));
 if(!created.length||new Set(created.map(x=>x.name.toLowerCase())).size!==created.length)throw Error("ambiguous_candidate_schema");
 const collisions=created.filter(x=>names.has(x.name.toLowerCase())).map(x=>x.name);
 if(collisions.length)throw Error("schema_collision:"+collisions.join(","));
 if(created.some(x=>/fixture|company_|managed_agent|qa_control/i.test(x.name)))throw Error("rehearsal_only_object");
 return Object.freeze({authorized:false,source:"aa3f38a70879ca2bd92655331fc30af5ef4e388c",created,sql});
}
export function buildBoundedAgentSchemaPlan(objects){
 const parts=Object.fromEntries(Object.entries(pins).map(([name,expected])=>{
  const bytes=readFileSync(new URL(name,import.meta.url));
  const actual=createHash('sha1').update('blob '+bytes.length+String.fromCharCode(0)).update(bytes).digest('hex');
  if(actual!==expected)throw Error('agent_schema_source_changed:'+name);
  return [name,bytes.toString('utf8')];
 }));
 return planBoundedAgentSchema(parts,objects);
}
