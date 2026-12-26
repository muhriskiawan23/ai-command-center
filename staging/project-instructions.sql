CREATE TABLE IF NOT EXISTS project_instruction (
 project_id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 2000),
 updated_at INTEGER NOT NULL
);
