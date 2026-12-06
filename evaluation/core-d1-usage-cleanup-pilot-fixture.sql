-- Disposable synthetic pilot only. Requires the pinned evaluation schemas.
CREATE TABLE core_usage_cleanup_pilot_marker(label TEXT PRIMARY KEY CHECK(label='bor-core-cleanup-4b2d50b4'));
INSERT INTO core_usage_cleanup_pilot_marker VALUES('bor-core-cleanup-4b2d50b4');
INSERT INTO users(id) VALUES('pilot-u1'),('pilot-u2');
INSERT INTO core_workspaces VALUES('pilot-w1','pilot-u1','synthetic',1),('pilot-w2','pilot-u2','synthetic',1);
INSERT INTO core_tasks VALUES('pilot-t1','pilot-u1','pilot-w1','pilot-r1',1),('pilot-t2','pilot-u2','pilot-w2','pilot-r2',1);
INSERT INTO core_task_journals VALUES('pilot-u1','pilot-w1','pilot-t1','[]',0),('pilot-u2','pilot-w2','pilot-t2','[]',0);
INSERT INTO core_task_budget_reservations VALUES
('pilot-u1','pilot-w1','pilot-t1','chat',0,'pilot-op1',printf('%064d',0),'2000-01-01','openai','fixture',1,'pilot:marker:1','fixture',printf('%064d',0)),
('pilot-u2','pilot-w2','pilot-t2','chat',0,'pilot-op2',printf('%064d',0),'2000-01-01','openai','fixture',1,'pilot:marker:2','fixture',printf('%064d',0));
INSERT INTO core_task_budget_account_pins VALUES
('pilot-op1','provider:openai:backup:text:global:micro-usd:pool:user:account:'||printf('%064x',1)),
('pilot-op2','provider:openai:backup:text:global:micro-usd:pool:user:account:'||printf('%064x',2));
INSERT INTO daily_usage VALUES
('2000-01-01','provider:openai:backup:text:global:micro-usd',1,1),
('2000-01-01','provider:openai:backup:text:global:micro-usd:pool:user',1,1),
('2000-01-01','provider:openai:backup:text:global:micro-usd:pool:user:account:'||printf('%064x',1),1,1),
('2000-01-01','provider:openai:backup:text:global:micro-usd:pool:user:account:'||printf('%064x',2),1,1),
('2000-01-01','pilot:marker:1',1,1),('2000-01-01','pilot:marker:2',1,1);
WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<129)
INSERT INTO daily_usage SELECT '2000-01-01','pilot:old:'||i,1,1 FROM n;
INSERT INTO daily_usage VALUES('2000-01-04','pilot:young',1,1);
