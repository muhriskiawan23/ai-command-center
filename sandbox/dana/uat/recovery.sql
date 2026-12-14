CREATE TABLE dana_uat_run_v2(slot INTEGER PRIMARY KEY CHECK(slot=1),run_id TEXT NOT NULL UNIQUE,started_ms INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('claimed','complete','review')));
CREATE TABLE dana_uat_case_v2(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 5),run_id TEXT NOT NULL REFERENCES dana_uat_run_v2(run_id),name TEXT NOT NULL,reference TEXT NOT NULL,expected TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('claimed','passed','review')),http_status INTEGER,response_code TEXT);
CREATE TRIGGER dana_uat_run_v2_no_delete BEFORE DELETE ON dana_uat_run_v2 BEGIN SELECT RAISE(ABORT,'UAT evidence retained'); END;
CREATE TRIGGER dana_uat_run_v2_guard BEFORE UPDATE ON dana_uat_run_v2 WHEN OLD.state!='claimed' OR NEW.state NOT IN ('complete','review') OR NEW.slot IS NOT OLD.slot OR NEW.run_id IS NOT OLD.run_id OR NEW.started_ms IS NOT OLD.started_ms BEGIN SELECT RAISE(ABORT,'UAT run immutable'); END;
CREATE TRIGGER dana_uat_case_v2_no_delete BEFORE DELETE ON dana_uat_case_v2 BEGIN SELECT RAISE(ABORT,'UAT evidence retained'); END;
CREATE TRIGGER dana_uat_case_v2_guard BEFORE UPDATE ON dana_uat_case_v2 WHEN OLD.state!='claimed' OR NEW.state NOT IN ('passed','review') OR NEW.seq IS NOT OLD.seq OR NEW.run_id IS NOT OLD.run_id OR NEW.name IS NOT OLD.name OR NEW.reference IS NOT OLD.reference OR NEW.expected IS NOT OLD.expected BEGIN SELECT RAISE(ABORT,'UAT case immutable'); END;
-- Sandbox UAT evidence only. Apply only while the runner is disarmed and journal empty.
-- Preserve singleton no-op semantics even for INSERT OR REPLACE.
CREATE TRIGGER dana_uat_run_v2_insert_once BEFORE INSERT ON dana_uat_run_v2
WHEN EXISTS(SELECT 1 FROM dana_uat_run_v2)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER dana_uat_run_v2_initial_state BEFORE INSERT ON dana_uat_run_v2
WHEN NEW.state<>'claimed' OR typeof(NEW.started_ms)<>'integer' OR NEW.started_ms<0 OR length(NEW.run_id) NOT BETWEEN 1 AND 64 OR NEW.run_id GLOB '*[^A-Za-z0-9._-]*'
BEGIN SELECT RAISE(ABORT,'invalid initial UAT run'); END;
CREATE TRIGGER dana_uat_case_v2_initial_state BEFORE INSERT ON dana_uat_case_v2
WHEN NEW.state<>'claimed' OR NEW.http_status IS NOT NULL OR NEW.response_code IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM dana_uat_run_v2 r WHERE r.run_id=NEW.run_id AND r.state='claimed')
 OR NEW.seq<>(SELECT count(*)+1 FROM dana_uat_case_v2)
 OR EXISTS(SELECT 1 FROM dana_uat_case_v2 c WHERE c.state<>'passed' OR c.reference=NEW.reference)
 OR length(NEW.reference) NOT BETWEEN 1 AND 25 OR NEW.reference GLOB '*[^A-Za-z0-9._-]*'
 OR NEW.name IS NOT CASE NEW.seq WHEN 1 THEN 'CreateOrderRedirect' WHEN 2 THEN 'CreateOrderInconsistentRequest' WHEN 3 THEN 'CreateOrderInvalidFieldFormat' WHEN 4 THEN 'CreateOrderInvalidMandatoryField' WHEN 5 THEN 'CreateOrderUnauthorized' END
 OR NEW.expected IS NOT CASE NEW.seq WHEN 1 THEN '2005400' WHEN 2 THEN '4045418' WHEN 3 THEN '4005401' WHEN 4 THEN '4005402' WHEN 5 THEN '4015400' END
BEGIN SELECT RAISE(ABORT,'invalid initial UAT case'); END;
CREATE TRIGGER dana_uat_case_v2_result_guard BEFORE UPDATE ON dana_uat_case_v2
WHEN NOT EXISTS(SELECT 1 FROM dana_uat_run_v2 r WHERE r.run_id=NEW.run_id AND r.state='claimed')
 OR (NEW.state='passed' AND (NEW.response_code IS NOT NEW.expected OR NEW.http_status IS NOT CAST(substr(NEW.expected,1,3) AS INTEGER)))
 OR (NEW.state='review' AND ((NEW.http_status IS NOT NULL AND (typeof(NEW.http_status)<>'integer' OR NEW.http_status NOT BETWEEN 100 AND 599)) OR (NEW.response_code IS NOT NULL AND (length(NEW.response_code)<>7 OR NEW.response_code GLOB '*[^0-9]*'))))
BEGIN SELECT RAISE(ABORT,'invalid UAT case result'); END;
CREATE TRIGGER dana_uat_run_v2_complete_guard BEFORE UPDATE ON dana_uat_run_v2
WHEN NEW.state='complete' AND (SELECT count(*) FROM dana_uat_case_v2 c WHERE c.run_id=NEW.run_id AND c.state='passed')<>5
BEGIN SELECT RAISE(ABORT,'incomplete UAT evidence'); END;

-- A fresh run requires a confirmed provider not-found for the original case.
CREATE TRIGGER dana_uat_run_v2_recovery_gate BEFORE INSERT ON dana_uat_run_v2
WHEN NOT EXISTS(
 SELECT 1 FROM dana_uat_run_v1 r
 JOIN dana_uat_case_v1 c ON c.seq=1 AND c.run_id=r.run_id
 JOIN dana_uat_lookup_v1 l ON l.id=1 AND l.run_id=r.run_id
 WHERE r.slot=1 AND r.state='review' AND c.name='CreateOrderRedirect' AND c.state='review'
 AND l.state='not_found' AND l.http_status=404 AND l.response_code='4045501'
 AND r.run_id<>NEW.run_id
) BEGIN SELECT RAISE(ABORT,'previous order not reconciled'); END;
CREATE TRIGGER dana_uat_case_v2_distinct_ref BEFORE INSERT ON dana_uat_case_v2
WHEN EXISTS(SELECT 1 FROM dana_uat_case_v1 c WHERE c.reference=NEW.reference)
BEGIN SELECT RAISE(ABORT,'original UAT reference cannot be reused'); END;
