import { getDanaCommercialAccountContext } from '../dana-commercial-notify-runtime.js';

export const COMMERCIAL_IMAGE_MODEL = 'gpt-image-2.6-flare';
export const COMMERCIAL_IMAGE_TARIFF = 'openai-flare-standard-2026-12-14';
const provider = 'openai';
const receiptPattern = /^req_[A-Za-z0-9_-]{1,120}$/;
const eligibleLots = `FROM bor_commercial_credit_lots l JOIN dana_review_meter_balance b
  ON b.invoice_id=l.order_id AND b.owner_id=l.user_id
  WHERE l.user_id=?1 AND l.starts_ms<=?2 AND l.ends_ms>?2 AND l.settled_ms<=?2
  AND b.grant_units-b.spent_units-b.held_units>=?3`;

export function commercialImageConfigured(env) {
  return env.BOR_IMAGE_COMMERCIAL_LEDGER_ENABLED === 'true' &&
    env.DANA_COMMERCIAL_MODE === 'production-authorized-v1' && Boolean(env.DANA_COMMERCIAL_DB) &&
    env.IMAGE_PILOT_OWNER_BUDGET_USD === '2' && env.IMAGE_PROVIDER_TOTAL_ATTEMPT_LIMIT === '1' &&
    env.OPENAI_IMAGE_MODEL === COMMERCIAL_IMAGE_MODEL && env.IMAGE_TARIFF_VERSION === COMMERCIAL_IMAGE_TARIFF;
}

export async function commercialImageCreditAvailable(env, owner, units, now = Date.now()) {
  if (typeof owner !== 'string' || !/^\d{6,64}$/.test(owner)) return false;
  const { db } = await getDanaCommercialAccountContext(env);
  return Boolean(await db.prepare('SELECT l.order_id '+eligibleLots+' LIMIT 1').bind(owner,now,units).first());
}

export function measuredImageCost(usage) {
  const { text_tokens, image_tokens } = usage.input_tokens_details;
  return Number(5n*BigInt(text_tokens)+8n*BigInt(image_tokens)+30n*BigInt(usage.output_tokens));
}

export async function getCommercialImageMeter(env, row) {
  const { db } = await getDanaCommercialAccountContext(env);
  const operationId = 'image:'+row.id;
  const owner = row.user_id;
  const units = row.credits;
  const quote = JSON.stringify({provider,model:row.model,version:row.tariff_version,modality:'image',maxUnitsCost:units});
  return {
    async claim(now = Date.now()) {
      const write = await db.prepare(`INSERT INTO dana_review_meter_hold
        SELECT ?4,l.order_id,l.user_id,?5,?6,?7,'image',?8,?3,?2 `+eligibleLots+`
        AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=?4)
        AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h WHERE h.provider=?5 AND h.modality='image')
        ORDER BY l.ends_ms,l.order_id LIMIT 1`)
        .bind(owner,now,units,operationId,provider,row.model,row.tariff_version,quote).run();
      return write?.success === true && write.meta?.changes === 1;
    },
    async settle(receiptId, amount, now = Date.now()) {
      if (!receiptPattern.test(receiptId ?? '') || !Number.isSafeInteger(amount) || amount<=0 || amount>units) return false;
      // A retry may read the existing result after an acknowledgement was lost.
      await db.prepare(`INSERT INTO dana_review_meter_outcome
        (request_id,invoice_id,owner_id,provider,receipt_id,kind,units,final_ms)
        SELECT request_id,invoice_id,owner_id,provider,?1,'measured',?2,?3
        FROM dana_review_meter_hold WHERE request_id=?4 AND owner_id=?5 AND quote_json=?6
          AND NOT EXISTS (SELECT 1 FROM dana_review_meter_outcome WHERE request_id=?4)`)
        .bind(receiptId,amount,now,operationId,owner,quote).run();
      const result = await db.prepare(`SELECT kind,receipt_id,units FROM dana_review_meter_outcome
        WHERE request_id=? AND owner_id=? AND provider=?`).bind(operationId,owner,provider).first();
      return result?.kind==='measured' && result.receipt_id===receiptId && result.units===amount;
    },
  };
}
