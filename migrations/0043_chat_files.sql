-- Persist extracted text (not original file bytes) for signed-in chat follow-ups.
-- Additive migration; deleting the conversation or account deletes its text.
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_chat_files_owner
  ON conversations(id, user_id);

CREATE TABLE IF NOT EXISTS chat_files (
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  part INTEGER NOT NULL CHECK(part >= 0),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, user_id, name, part),
  FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON DELETE CASCADE
);
