import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createD1} from './e2e/harness.js';
import {runScenario} from '../evaluation/hosted-app-capabilities-worker.mjs';
import {runHostedDurableAgentContinuation} from '../evaluation/hosted-durable-agent-continuation.mjs';
import {loadCoreResearchStagingMigration} from '../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../scripts/prepare-core-studio-report-staging.mjs';

test('D1-only synthetic durable Agent continuation uses actual app router and preserves cleanup',async t=>{
 const db=createD1();t.after(()=>db.sqlite.close());
 db.sqlite.exec(loadCoreResearchStagingMigration().sql);db.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
 for(const p of ['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql'])db.sqlite.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 const binding=Object.freeze({prepare:db.prepare,batch:db.batch});let agent;
 const result=await runScenario(binding,{localContinuation:async context=>{agent=await runHostedDurableAgentContinuation(context);}});
 assert.equal(agent.cases.length,12);assert.equal(agent.externalDispatch,false);assert.equal(result.cases.length,29);assert.equal(result.searchCalls,1);assert.equal(result.syntheticProviders,true);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()').get().n,0);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM core_automation_schedules WHERE revoked=0').get().n,0);
 assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('continuation rejects non-fixture owner before accessing database',async()=>{
 let touched=false;const db={prepare(){touched=true;throw Error('unexpected')},batch(){touched=true;throw Error('unexpected')}};
 await assert.rejects(runHostedDurableAgentContinuation({db,scope:{userId:'real-user',workspaceId:'chat:hosted-app-qa-conversation'},request(){}}),/agent_qa_scope_denied/);assert.equal(touched,false);
});
