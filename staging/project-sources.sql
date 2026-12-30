CREATE TABLE IF NOT EXISTS project_source (
 source_id TEXT PRIMARY KEY,
 project_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 10000),
 created_at INTEGER NOT NULL
);
