// QA only. Repeat an expired no-op benchmark without deleting historical rows.
// Execute the plan in one atomic batch after verifying isolated Worker ingress and cron.
import {planScan8Fixture} from './hosted-review-scan8-fixture.mjs';
const markerSql='CREATE TABLE hosted_review_scan8_window_control (id INTEGER PRIMARY KEY CHECK(id=1),window_start INTEGER NOT NULL,window_end INTEGER NOT NULL CHECK(window_end>window_start),run_id TEXT NOT NULL UNIQUE)';
export function planNoopRetryScan8Fixture(input,{previousRunId,previousEnd,scheduleCount}={}){
 const p=planScan8Fixture(input);
 if(!/^[a-f0-9]{24}$/.test(previousRunId??'')||previousRunId===input.runId||!Number.isSafeInteger(previousEnd)||previousEnd>input.now||!Number.isSafeInteger(scheduleCount)||scheduleCount<24||p.statements[1].sql!==markerSql)throw Error('invalid_noop_retry');
 const owner='scan8-qa-'+previousRunId;
 const fence={sql:`SELECT json(CASE WHEN (unixepoch()>=? AND unixepoch()<=? AND
  EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hosted_review_scan8_window_control' AND sql=?) AND
  NOT EXISTS(SELECT 1 FROM hosted_review_scan8_window_control) AND
  (SELECT count(*) FROM core_automation_schedules)=? AND
  (SELECT count(*) FROM core_automation_schedules WHERE user_id=?)=24 AND
  (SELECT count(*) FROM core_automation_consents WHERE user_id=? AND expires_at=?)=3 AND
  (SELECT count(*) FROM core_automation_consents WHERE user_id=?)=3 AND
  NOT EXISTS(SELECT 1 FROM core_automation_consents WHERE expires_at>unixepoch()) AND
  NOT EXISTS(SELECT 1 FROM core_tasks WHERE user_id=?) AND
  NOT EXISTS(SELECT 1 FROM core_automation_occurrences WHERE user_id=?)) THEN 'null' ELSE 'noop retry preflight failed' END)`,params:[input.now-5,input.start,markerSql,scheduleCount,owner,owner,previousEnd,owner,owner,owner]};
 return {...p,statements:[fence,p.statements[0],...p.statements.slice(2)]};
}
