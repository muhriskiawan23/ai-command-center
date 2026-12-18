// QA-only statement planner; no network, credentials, execution or deployment.
// The operator must use the isolated QA D1 and execute all seed statements in
// one atomic batch, after verifying that cron and public ingress are disabled.
export function planScan8Fixture({runId,start,end,oldestDue,generation,now}) {
 if(typeof runId!=='string'||!/^[a-f0-9]{24}$/.test(runId)||
    ![start,end,oldestDue,generation,now].every(Number.isSafeInteger)||
    now<1000000000||start<now||start>now+900||end-start!==2700||
    oldestDue<25||oldestDue>now||end-(oldestDue-25)>2592000||generation<0)
   throw Error('invalid_scan8_fixture');
 const owner='scan8-qa-'+runId,workspace=owner+'-workspace';
 const stmt=(sql,...params)=>({sql,params});
 const guard=(condition,...params)=>stmt(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'scan8 fixture preflight failed' END)`,...params);
 const statements=[guard(`unixepoch()<=? AND unixepoch()>=? AND
   NOT EXISTS(SELECT 1 FROM users WHERE id=?) AND NOT EXISTS(SELECT 1 FROM core_workspaces WHERE id=?) AND
   NOT EXISTS(SELECT 1 FROM sessions WHERE expires_at>unixepoch()) AND
   (SELECT min(next_due) FROM core_automation_schedules)=? AND
   EXISTS(SELECT 1 FROM core_automation_tick_state WHERE id=1 AND generation=? AND cursor_json IS NULL AND lease_id IS NULL AND lease_until IS NULL) AND
   NOT EXISTS(SELECT 1 FROM core_automation_schedules s JOIN core_automation_consents c ON c.user_id=s.user_id AND c.workspace_id=s.workspace_id AND c.schedule_id=s.schedule_id AND c.consent_version=s.consent_version WHERE s.revoked=0 AND c.issued_at<? AND c.expires_at>?)`,start,now-5,owner,workspace,oldestDue,generation,end,start),
   stmt('CREATE TABLE hosted_review_scan8_window_control (id INTEGER PRIMARY KEY CHECK(id=1),window_start INTEGER NOT NULL,window_end INTEGER NOT NULL CHECK(window_end>window_start),run_id TEXT NOT NULL UNIQUE)'),
   stmt('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',owner,owner+'@example.invalid',now,now),
   stmt('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)',workspace,owner,'Synthetic scan8 benchmark',now)];
 for(let i=1;i<=24;i++){
   const schedule='scan8-'+String(i).padStart(2,'0'),ref=owner+'-'+schedule,due=oldestDue-25+i;
   // A long interval places every completed schedule beyond the test window.
   statements.push(stmt('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due,revoked) VALUES(?,?,?,1,?,2592000,?,0)',owner,workspace,schedule,ref,due));
   if(i%8===0)statements.push(stmt('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,1,?,2592000,?,?,?)',owner,workspace,schedule,ref,due-1,due,end));
 }
 statements.push(guard(`(SELECT count(*) FROM core_automation_schedules WHERE user_id=? AND workspace_id=?)=24 AND (SELECT count(*) FROM core_automation_consents WHERE user_id=? AND workspace_id=?)=3`,owner,workspace,owner,workspace),stmt('INSERT INTO hosted_review_scan8_window_control(id,window_start,window_end,run_id) VALUES(1,?,?,?)',start,end,runId));
 return {authorized:false,owner,workspace,window:'scan8-qa:'+start+':'+end,statements,disarm:stmt('DELETE FROM hosted_review_scan8_window_control WHERE id=1 AND run_id=? AND window_start=? AND window_end=?',runId,start,end)};
}
