-- Isolated BOR Core candidate. Apply after the chat and core research evidence schemas.
CREATE TABLE core_chat_research (
  response_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  producer_task_id TEXT NOT NULL,
  studio_task_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  FOREIGN KEY(user_id, workspace_id, producer_task_id)
    REFERENCES core_tasks(user_id, workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY(user_id, workspace_id, studio_task_id)
    REFERENCES core_tasks(user_id, workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX core_chat_research_chat ON core_chat_research(user_id, conversation_id, response_id);

CREATE TRIGGER core_chat_research_cleanup AFTER DELETE ON core_chat_research
BEGIN
  DELETE FROM core_tasks
    WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id
      AND id IN (OLD.producer_task_id, OLD.studio_task_id);
  DELETE FROM core_workspaces
    WHERE user_id=OLD.user_id AND id=OLD.workspace_id
      AND NOT EXISTS (SELECT 1 FROM core_tasks WHERE user_id=OLD.user_id AND workspace_id=OLD.workspace_id);
END;
