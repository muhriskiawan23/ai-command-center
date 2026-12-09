-- Private synthetic QA control only. No production migration or binding.
CREATE TABLE core_agent_qa_control (
 id INTEGER PRIMARY KEY CHECK(id=1),
 owner_id TEXT NOT NULL CHECK(substr(owner_id,1,9)='agent-qa-') REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('off','armed')),
 expires_at INTEGER NOT NULL CHECK(typeof(expires_at)='integer' AND expires_at>=0)
);
