-- Synthetic stand-in for observed legacy ledger/schema drift; no real account data.
CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT INTO d1_migrations(name) VALUES('0001_auth_and_chat.sql'),('0042_user_tasks.sql'),('0044_task_chat_requests.sql'),('0045_user_task_cancellation.sql');
CREATE TABLE chat_files (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL, part INTEGER NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(conversation_id,name,part)
);
INSERT INTO users(id,email,name,created_at,updated_at) VALUES('migration-witness','witness@example.test','Synthetic witness',1,1);
INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES('migration-witness-chat','migration-witness','Synthetic witness',1,1);
INSERT INTO chat_files VALUES('migration-witness-chat','migration-witness','witness.txt',0,'unchanged synthetic data',1);
INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES('migration-witness-chat','migration-witness','user','unchanged synthetic message',1);
