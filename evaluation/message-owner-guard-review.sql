-- OFFLINE EXPERIMENT ONLY: not a migration, do not apply to remote D1.
-- Preflight before any future adoption: count orphaned/mismatched messages; stop unless zero.
CREATE TRIGGER review_messages_owner_insert BEFORE INSERT ON messages
WHEN NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id=NEW.conversation_id AND c.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'message_owner_mismatch'); END;
CREATE TRIGGER review_messages_owner_update BEFORE UPDATE OF conversation_id,user_id ON messages
WHEN NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id=NEW.conversation_id AND c.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT, 'message_owner_mismatch'); END;
CREATE TRIGGER review_conversations_owner_update BEFORE UPDATE OF user_id,id ON conversations
WHEN EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=OLD.id AND
 (m.conversation_id IS NOT NEW.id OR m.user_id IS NOT NEW.user_id))
BEGIN SELECT RAISE(ABORT, 'conversation_owner_mismatch'); END;
