-- Sandbox UAT evidence only. Apply only while the runner is disarmed and journal empty.
-- Preserve singleton no-op semantics even for INSERT OR REPLACE.
CREATE TRIGGER dana_uat_run_insert_once BEFORE INSERT ON dana_uat_run_v1
WHEN EXISTS(SELECT 1 FROM dana_uat_run_v1)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER dana_uat_run_initial_state BEFORE INSERT ON dana_uat_run_v1
WHEN NEW.state<>'claimed' OR typeof(NEW.started_ms)<>'integer' OR NEW.started_ms<0 OR length(NEW.run_id) NOT BETWEEN 1 AND 64 OR NEW.run_id GLOB '*[^A-Za-z0-9._-]*'
BEGIN SELECT RAISE(ABORT,'invalid initial UAT run'); END;
CREATE TRIGGER dana_uat_case_initial_state BEFORE INSERT ON dana_uat_case_v1
WHEN NEW.state<>'claimed' OR NEW.http_status IS NOT NULL OR NEW.response_code IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM dana_uat_run_v1 r WHERE r.run_id=NEW.run_id AND r.state='claimed')
 OR NEW.seq<>(SELECT count(*)+1 FROM dana_uat_case_v1)
 OR EXISTS(SELECT 1 FROM dana_uat_case_v1 c WHERE c.state<>'passed' OR c.reference=NEW.reference)
 OR length(NEW.reference) NOT BETWEEN 1 AND 25 OR NEW.reference GLOB '*[^A-Za-z0-9._-]*'
 OR NEW.name IS NOT CASE NEW.seq WHEN 1 THEN 'CreateOrderRedirect' WHEN 2 THEN 'CreateOrderInconsistentRequest' WHEN 3 THEN 'CreateOrderInvalidFieldFormat' WHEN 4 THEN 'CreateOrderInvalidMandatoryField' WHEN 5 THEN 'CreateOrderUnauthorized' END
 OR NEW.expected IS NOT CASE NEW.seq WHEN 1 THEN '2005400' WHEN 2 THEN '4045418' WHEN 3 THEN '4005401' WHEN 4 THEN '4005402' WHEN 5 THEN '4015400' END
BEGIN SELECT RAISE(ABORT,'invalid initial UAT case'); END;
CREATE TRIGGER dana_uat_case_result_guard BEFORE UPDATE ON dana_uat_case_v1
WHEN NOT EXISTS(SELECT 1 FROM dana_uat_run_v1 r WHERE r.run_id=NEW.run_id AND r.state='claimed')
 OR (NEW.state='passed' AND (NEW.response_code IS NOT NEW.expected OR NEW.http_status IS NOT CAST(substr(NEW.expected,1,3) AS INTEGER)))
 OR (NEW.state='review' AND ((NEW.http_status IS NOT NULL AND (typeof(NEW.http_status)<>'integer' OR NEW.http_status NOT BETWEEN 100 AND 599)) OR (NEW.response_code IS NOT NULL AND (length(NEW.response_code)<>7 OR NEW.response_code GLOB '*[^0-9]*'))))
BEGIN SELECT RAISE(ABORT,'invalid UAT case result'); END;
CREATE TRIGGER dana_uat_run_complete_guard BEFORE UPDATE ON dana_uat_run_v1
WHEN NEW.state='complete' AND (SELECT count(*) FROM dana_uat_case_v1 c WHERE c.run_id=NEW.run_id AND c.state='passed')<>5
BEGIN SELECT RAISE(ABORT,'incomplete UAT evidence'); END;
