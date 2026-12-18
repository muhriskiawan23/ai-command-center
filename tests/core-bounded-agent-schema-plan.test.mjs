import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBoundedAgentSchemaPlan} from '../evaluation/core-bounded-agent-schema-plan.mjs';
const inventory=[
  {
    "name": "users",
    "type": "table"
  },
  {
    "name": "sessions",
    "type": "table"
  },
  {
    "name": "daily_usage",
    "type": "table"
  },
  {
    "name": "core_workspaces",
    "type": "table"
  },
  {
    "name": "core_tasks",
    "type": "table"
  },
  {
    "name": "core_task_journals",
    "type": "table"
  },
  {
    "name": "core_task_events",
    "type": "table"
  },
  {
    "name": "core_task_outbox",
    "type": "table"
  },
  {
    "name": "core_action_approvals",
    "type": "table"
  },
  {
    "name": "core_automation_tick_state",
    "type": "table"
  },
  {
    "name": "core_forge_reviewed_patches",
    "type": "table"
  },
  {
    "name": "core_chat_workspace_memories",
    "type": "table"
  }
];
test('bounded candidate is additive and explicitly unauthorized',()=>{
 const p=buildBoundedAgentSchemaPlan(inventory);
 assert.equal(p.authorized,false);
 assert.ok(p.created.some(x=>x.name==='core_agent_response_pins'));
 assert.ok(p.created.some(x=>x.name==='core_task_budget_policies'));
 assert.ok(!p.sql.includes('CREATE TABLE IF NOT EXISTS '));
});
test('missing dependency and preexisting object fail closed',()=>{
 assert.throws(()=>buildBoundedAgentSchemaPlan(inventory.filter(x=>x.name!=='core_task_journals')),/missing_base_tables/);
 assert.throws(()=>buildBoundedAgentSchemaPlan([...inventory,{type:'table',name:'core_agent_response_pins'}]),/schema_collision/);
 assert.throws(()=>buildBoundedAgentSchemaPlan([...inventory,inventory[0]]),/ambiguous_schema_inventory/);
});
