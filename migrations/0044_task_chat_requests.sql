-- Replay fence for chat-driven Tasks. No existing data is rewritten.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_tasks_id_owner ON user_tasks(id, user_id);
CREATE TABLE IF NOT EXISTS task_chat_requests (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  command_hash TEXT NOT NULL CHECK(length(command_hash) = 64),
  state TEXT NOT NULL CHECK(state IN ('running','complete')),
  response TEXT CHECK(response IS NULL OR length(response) <= 64000),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, request_id),
  FOREIGN KEY(task_id, user_id) REFERENCES user_tasks(id, user_id) ON DELETE CASCADE,
  CHECK((state = 'running' AND response IS NULL) OR (state = 'complete' AND response IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_task_chat_requests_task ON task_chat_requests(task_id,user_id);
