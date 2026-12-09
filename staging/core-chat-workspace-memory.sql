-- Isolated candidate only; apply after baseline memory and Core workspace schema.
-- No production migration registration.
CREATE TABLE core_chat_workspace_memory_settings (
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 updated_at INTEGER NOT NULL,
 CHECK(workspace_id='chat:'||conversation_id),
 PRIMARY KEY(user_id,workspace_id),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE
);
CREATE INDEX core_chat_workspace_memory_conversation ON core_chat_workspace_memory_settings(conversation_id);
CREATE TABLE core_chat_workspace_memories (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL,
 content TEXT NOT NULL CHECK(length(content) BETWEEN 3 AND 200),
 created_at INTEGER NOT NULL,
 UNIQUE(user_id,workspace_id,content COLLATE NOCASE),
 FOREIGN KEY(user_id,workspace_id) REFERENCES core_chat_workspace_memory_settings(user_id,workspace_id) ON DELETE CASCADE
);
CREATE INDEX core_chat_workspace_memories_scope ON core_chat_workspace_memories(user_id,workspace_id,created_at DESC,id);
