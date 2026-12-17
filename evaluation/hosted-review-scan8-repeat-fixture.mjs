// QA-only repeat planner. Apply only as a single atomic batch on the previously
// verified isolated QA database with ingress and cron disabled. No history deletion.
import {planScan8Fixture} from './hosted-review-scan8-fixture.mjs';
const markerSql='CREATE TABLE hosted_review_scan8_window_control (id INTEGER PRIMARY KEY CHECK(id=1),window_start INTEGER NOT NULL,window_end INTEGER NOT NULL CHECK(window_end>window_start),run_id TEXT NOT NULL UNIQUE)';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
export function planRepeatScan8Fixture(input,{previousRunId,previousCursor,scheduleCount}={}){
 const plan=planScan8Fixture(input);
 let cursor;
 try{cursor=JSON.parse(previousCursor);}catch{throw Error('invalid_prior_checkpoint');}
 if(!/^[a-f0-9]{24}$/.test(previousRunId??'')||previousRunId===input.runId||!Number.isSafeInteger(scheduleCount)||scheduleCount<24||input.generation<1||typeof previousCursor!=='string'||!Array.isArray(cursor)||cursor.length!==4||!Number.isSafeInteger(cursor[0])||cursor[0]<0||cursor[0]>input.now||!cursor.slice(1).every(id)||JSON.stringify(cursor)!==previousCursor)throw Error('invalid_prior_checkpoint');
 const owner='scan8-qa-'+previousRunId;
 const stmt=(sql,...params)=>({sql,params});
 const guard=(condition,...params)=>stmt(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'scan8 repeat preflight failed' END)`,...params);
 if(plan.statements[1].sql!==markerSql)throw Error('marker_contract_changed');
 const fence=guard(`unixepoch()>=? AND unixepoch()<=? AND
  EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hosted_review_scan8_window_control' AND sql=?) AND
  NOT EXISTS(SELECT 1 FROM hosted_review_scan8_window_control) AND
  NOT EXISTS(SELECT 1 FROM sessions WHERE expires_at>unixepoch()) AND
  (SELECT count(*) FROM core_automation_schedules)=? AND
  (SELECT min(next_due) FROM core_automation_schedules)=? AND
  (SELECT count(*) FROM core_automation_schedules WHERE user_id=?)=24 AND
  (SELECT count(*) FROM core_automation_consents WHERE user_id=?)=3 AND
  NOT EXISTS(SELECT 1 FROM core_automation_consents WHERE expires_at>unixepoch()) AND
  (SELECT count(*) FROM core_tasks WHERE user_id=?)=3 AND
  (SELECT count(*) FROM core_automation_occurrences WHERE user_id=?)=3 AND
  (SELECT count(*) FROM core_task_journals WHERE user_id=? AND revision=0)=3 AND
  NOT EXISTS(SELECT 1 FROM core_task_events WHERE user_id=?) AND
  EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=? AND cursor_json=? AND lease_id IS NULL AND lease_until IS NULL)`,input.now-5,input.start,markerSql,scheduleCount,input.oldestDue,owner,owner,owner,owner,owner,owner,input.generation,previousCursor);
 const reset=stmt('UPDATE core_automation_tick_state SET cursor_json=NULL WHERE id=1 AND generation=? AND cursor_json=? AND lease_id IS NULL AND lease_until IS NULL',input.generation,previousCursor);
 return {...plan,previousCursor,statements:[fence,reset,plan.statements[0],...plan.statements.slice(2)]};
}
