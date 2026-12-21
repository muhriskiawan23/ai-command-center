-- Add a durable mapping from opaque journal message IDs to the existing
-- INTEGER AUTOINCREMENT primary key. NULL remains valid for historical rows
-- and for messages created before journal-first cutover.
ALTER TABLE messages ADD COLUMN journal_message_id TEXT;

-- A stable journal ID may identify at most one D1 message. The partial index
-- intentionally permits any number of historical NULL values.
CREATE UNIQUE INDEX idx_messages_journal_message_id
  ON messages(journal_message_id)
  WHERE journal_message_id IS NOT NULL;
