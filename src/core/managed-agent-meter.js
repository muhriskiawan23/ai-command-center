// Inactive managed-agent reservation adapter. No public route or settlement.
// Provider spend_control is best effort, NOT a hard spend guarantee.
// A separate approved journal, reconciliation contract and provider budget
// are required before dispatch is enabled. Never debit a rounded session cost.
import { getDanaCommercialAccountContext } from '../dana-commercial-notify-runtime.js';
import { sha256Hex } from '../http.js';

const provider='openai';
const tariff='managed-agent-owner-pilot-v1';
const modality='external';
const ownerPattern=/^\d{6,64}$/;
const requestPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const modelPattern=/^[A-Za-z0-9._-]{1,100}$/;
const pilotCents=1;
const maxUnits=10000; // USD 0.01 nominal hold; does not bound provider overrun.

export async function createManagedAgentMeter(env,ownerId,kind,requestId,clock=Date.now){
 if(env?.DANA_COMMERCIAL_MODE!=='production-authorized-v1'||
    env.BOR_OPENAI_AGENTS_ENABLED!=='true'||
    env.BOR_OPENAI_AGENTS_METER_PROFILE!==tariff||
    env.BOR_OPENAI_AGENTS_MAX_CENTS!=='1'||
    typeof env.BOR_OPENAI_AGENTS_API_KEY!=='string'||!env.BOR_OPENAI_AGENTS_API_KEY.trim()||
    typeof env.BOR_OPENAI_AGENTS_MODEL!=='string'||!modelPattern.test(env.BOR_OPENAI_AGENTS_MODEL)||
    typeof ownerId!=='string'||!ownerPattern.test(ownerId)||env.BOR_OPENAI_AGENTS_PILOT_OWNER_ID!==ownerId||
    !['agent','forge'].includes(kind)||typeof requestId!=='string'||!requestPattern.test(requestId))return null;
 const {db}=await getDanaCommercialAccountContext(env);
 const operationKey=await sha256Hex(JSON.stringify(['bor-managed-agent-v1',ownerId,kind,requestId.toLowerCase()]));
 const model=env.BOR_OPENAI_AGENTS_MODEL;
 return Object.freeze({operationKey,limitCents:pilotCents,
  async claimDispatch(claim){
   try {
    if(claim?.operationKey!==operationKey||claim.kind!==kind||claim.model!==model||claim.limitCents!==pilotCents||
       claim.minimumHoldMicroUsd!==maxUnits||typeof claim.requestDigest!=='string'||!/^[a-f0-9]{64}$/.test(claim.requestDigest))return false;
    const quote=JSON.stringify({provider,model,version:tariff,modality,maxUnitsCost:maxUnits,kind,limitCents:pilotCents,operationKey,requestDigest:claim.requestDigest});
    const now=clock();
    if(!Number.isSafeInteger(now)||now<0)return false;
   // One lifetime attempt across both Agent and Forge in this exact pilot.
   // The ledger enforces real settlement, owner/lot eligibility, immutable hold
   // and atomic debit invariants; no receipt is inferred from session status.
    const result=await db.prepare(`INSERT INTO dana_review_meter_hold
      SELECT ?1,l.order_id,l.user_id,?2,?3,?4,?5,?6,?7,?8
      FROM bor_commercial_credit_lots l JOIN dana_review_meter_balance b ON b.invoice_id=l.order_id AND b.owner_id=l.user_id
      WHERE l.user_id=?9 AND l.starts_ms<=?8 AND l.ends_ms>?8 AND l.settled_ms<=?8
        AND b.grant_units-b.spent_units-b.held_units>=?7
        AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=?1)
        AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE provider=?2 AND rate_version=?4 AND modality=?5)
      ORDER BY l.ends_ms,l.order_id LIMIT 1`)
      .bind(operationKey,provider,model,tariff,modality,quote,maxUnits,now,ownerId).run();
    return result?.success===true&&result.meta?.changes===1;
   }catch{return false;}
  }
 });
}
