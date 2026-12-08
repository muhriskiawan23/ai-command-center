// Candidate-only persistent one-shot admission. No network, receipt, payment,
// raw prompt or session token persistence. Claims do not prove dispatch.
// Retain ambiguous claims; never automatically clear or redispatch.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function claimCoreChatAttempt(db,{userId,requestId,sessionHash}={}){
 if(!db?.prepare||typeof userId!=='string'||!userId||typeof requestId!=='string'||!uuid.test(requestId)||
   typeof sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(sessionHash))return {status:'unavailable'};
 try{
  const row=await db.prepare(`INSERT INTO core_chat_attempt_claims(user_id,request_id,claimed_at)
   SELECT ?,?,unixepoch() WHERE EXISTS (
    SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>unixepoch()
   )
   ON CONFLICT(user_id,request_id) DO NOTHING RETURNING request_id`)
   .bind(userId,requestId.toLowerCase(),sessionHash,userId).first();
  return {status:row?.request_id===requestId.toLowerCase()?'claimed':'held'};
 }catch{return {status:'unavailable'};}
}
