// Temporary production owner-only canary, not a paid entitlement.
// Paid Basic/Pro must be resolved from the DOKU subscription ledger after its
// independently gated release. No assumed Basic and no legacy gateway lookup.
export function automationOwner(env) {
  const owner=env.BOR_AI_JOBS_OWNER_ID;
  return env.BOR_AI_JOBS_RUNTIME_MODE==='owner_canary_v1' &&
    typeof owner==='string' && /^\d{6,255}$/.test(owner) &&
    owner===env.BOR_FEEDBACK_REPORT_OWNER_ID ? owner : null;
}
export async function resolveAiJobsPlan(owner,env) {
  if(!owner||owner!==automationOwner(env)||!env.DB?.prepare)return null;
  const user=await env.DB.prepare('SELECT id FROM users WHERE id=?').bind(owner).first();
  return user?.id===owner?'owner_pilot':null;
}
