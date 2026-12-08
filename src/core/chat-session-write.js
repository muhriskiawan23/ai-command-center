// Server-only batch guard for existing Chat and Research persistence. The
// caller derives the token hash using the same authentication scheme as chat.
// Never expose it in a response, journal, error or log.
export function prepareChatSessionWriteFence(db,userId,sessionHash){
 if(typeof userId!=='string'||!userId||typeof sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(sessionHash))throw Error('invalid_chat_session_fence');
 return db.prepare(`SELECT json(CASE WHEN EXISTS (
  SELECT 1 FROM sessions WHERE token_hash=? AND user_id=?
  AND expires_at>unixepoch()
 ) THEN 'null' ELSE 'chat session changed' END) AS session_fence`).bind(sessionHash,userId);
}
