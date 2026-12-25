import { measuredVoiceCost } from './creative-usage-cost.js';
import { getDanaCommercialAccountContext } from '../dana-commercial-notify-runtime.js';
import { VOICE_POLICY } from '../voice-admission.mjs';
import { sha256Hex } from '../http.js';
import { SPEECH_MODEL } from './openai-speech.js';
import { TRANSCRIBE_MODEL } from './openai-transcribe.js';

const provider = 'openai';
const tariffVersion = 'openai-voice-2026-12-14';
const ownerIdPattern = /^\d{6,64}$/;
const requestPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const receiptPattern = /^(?:resp_|req_)[A-Za-z0-9_-]{1,120}$/;
const models = { speech: SPEECH_MODEL, transcribe: TRANSCRIBE_MODEL };
// Preserve one legacy reservation within the original account-wide pilot budget.
const legacyReserve = VOICE_POLICY.reserveMicrousd;

// Daily-budget mode: signed-in users share the UTC-day USD cap with images and
// each has a small per-kind request limit. Reservations are never released.
export const DAILY_VOICE_RESERVE_MICRO_USD = Object.freeze({ speech: 50000, transcribe: 10000 });
const DAILY_SUBJECT = 'paid:openai:global';
const DAILY_USER_LIMIT = 10;
function dailyVoice(env) {
  const usd = Number(env.BOR_PAID_DAILY_USD_LIMIT);
  if (env.DANA_COMMERCIAL_MODE === 'production-authorized-v1' || !(usd > 0 && usd <= 100)) return 0;
  return Math.floor(usd * 1e6);
}

export function voiceFeatures(env) {
  if (dailyVoice(env)) {
    const ready = env.BOR_CREATIVE_VOICE_ENABLED === 'true' && Boolean(env.DB &&
      typeof env.BOR_VOICE_OPENAI_API_KEY === 'string' && env.BOR_VOICE_OPENAI_API_KEY.trim());
    return {
      speech: ready && env.BOR_OPENAI_SPEECH_ENABLED === 'true',
      transcribe: ready && env.BOR_OPENAI_TRANSCRIBE_ENABLED === 'true',
    };
  }
  const enabled = env.BOR_CREATIVE_VOICE_ENABLED === 'true' &&
    env.BOR_VOICE_LEGACY_RECONCILED === 'true' &&
    env.DANA_COMMERCIAL_MODE === 'production-authorized-v1' &&
    Boolean(env.DANA_COMMERCIAL_DB && typeof env.BOR_VOICE_OPENAI_API_KEY === 'string' && env.BOR_VOICE_OPENAI_API_KEY.trim());
  return {
    speech: enabled && env.BOR_OPENAI_SPEECH_ENABLED === 'true',
    transcribe: enabled && env.BOR_OPENAI_TRANSCRIBE_ENABLED === 'true',
  };
}

export { measuredVoiceCost } from './creative-usage-cost.js';

export async function createVoiceMeter(env, ownerId, kind, requestId, clock = Date.now) {
  if (!Object.hasOwn(models,kind) || !voiceFeatures(env)[kind] || typeof ownerId !== 'string' || !ownerIdPattern.test(ownerId) ||
      !requestPattern.test(requestId)) return null;
  if (dailyVoice(env)) return createDailyVoiceMeter(env, ownerId, kind, requestId, clock);
  const { db } = await getDanaCommercialAccountContext(env);
  const operationId = await sha256Hex(JSON.stringify(['bor-creative-voice', ownerId, kind, requestId.toLowerCase()]));
  const model = models[kind];
  const limit = VOICE_POLICY.reserveMicrousd;
  const quote = JSON.stringify({provider, model, version: tariffVersion, modality: 'voice', maxUnitsCost: limit});
  let heldAt, invoiceId;
  return {
    operationId,
    async claim({operationId: candidate, model: modelUsed}) {
      if (candidate !== operationId || modelUsed !== model) return false;
      const now = clock();
      const dayStart = now - now % 86400000;
      // This single write checks the durable attempt cap, unknown outcomes,
      // owner and available settled lot together. Replay never reaches OpenAI.
      const result = await db.prepare(`INSERT INTO dana_review_meter_hold
        SELECT ?1,l.order_id,l.user_id,?2,?3,?4,'voice',?5,?6,?7
        FROM bor_commercial_credit_lots l
        JOIN dana_review_meter_balance b ON b.invoice_id=l.order_id AND b.owner_id=l.user_id
        WHERE l.user_id=?8 AND l.starts_ms<=?7 AND l.ends_ms>?7 AND l.settled_ms<=?7
          AND b.grant_units-b.spent_units-b.held_units>=?6
          AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold WHERE request_id=?1)
          AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h
            LEFT JOIN dana_review_meter_outcome o ON o.request_id=h.request_id
            WHERE h.provider=?2 AND h.modality='voice' AND o.request_id IS NULL)
          AND (SELECT COALESCE(sum(h.max_units),0) FROM dana_review_meter_hold h
            WHERE h.provider=?2 AND h.modality='voice')+?6+?9<=?10
          AND NOT EXISTS(SELECT 1 FROM dana_review_meter_hold h
            WHERE h.owner_id=?8 AND h.provider=?2 AND h.modality='voice' AND h.held_ms>=?11)
        ORDER BY l.ends_ms,l.order_id LIMIT 1`)
        .bind(operationId,provider,model,tariffVersion,quote,limit,now,ownerId,legacyReserve,VOICE_POLICY.poolMicrousd,dayStart).run();
      if (result?.success !== true || result.meta?.changes !== 1) return false;
      const row = await db.prepare('SELECT invoice_id,quote_json,held_ms FROM dana_review_meter_hold WHERE request_id=? AND owner_id=?')
        .bind(operationId,ownerId).first();
      if (!row?.invoice_id || row.quote_json !== quote || row.held_ms !== now) return false;
      invoiceId = row.invoice_id;
      heldAt = now;
      return true;
    },
    async settle(receiptId, usage) {
      const amount = measuredVoiceCost(kind, usage);
      if (!invoiceId || !receiptPattern.test(receiptId) || !Number.isSafeInteger(amount) ||
          amount <= 0 || amount > limit) return false;
      const finalAt = clock();
      if (finalAt < heldAt) return false;
      const write = await db.prepare(`INSERT INTO dana_review_meter_outcome
        (request_id,invoice_id,owner_id,provider,receipt_id,kind,units,final_ms)
        VALUES(?,?,?,?,?,'measured',?,?)`).bind(operationId,invoiceId,ownerId,provider,receiptId,amount,finalAt).run();
      // The existing SQL trigger commits the debit in the same write.
      return write?.success === true && write.meta?.changes >= 1;
    },
  };
}

async function createDailyVoiceMeter(env, ownerId, kind, requestId, clock) {
  const operationId = await sha256Hex(JSON.stringify(['bor-creative-voice', ownerId, kind, requestId.toLowerCase()]));
  const subject = `paid:voice:${kind}:` + await sha256Hex(ownerId);
  const reserve = DAILY_VOICE_RESERVE_MICRO_USD[kind];
  return {
    operationId,
    async claim({operationId: candidate, model}) {
      if (candidate !== operationId || model !== models[kind]) return false;
      const now = clock(), day = new Date(now).toISOString().slice(0,10), at = Math.floor(now / 1000);
      // One D1 transaction: the shared budget moves only if the user slot was taken.
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO daily_usage(day,subject,units,updated_at) SELECT ?1,?2,1,?3
          WHERE COALESCE((SELECT units FROM daily_usage WHERE day=?1 AND subject=?4),0)+?5<=?6
          ON CONFLICT(day,subject) DO UPDATE SET units=daily_usage.units+1, updated_at=excluded.updated_at
          WHERE daily_usage.units<?7`)
          .bind(day,subject,at,DAILY_SUBJECT,reserve,dailyVoice(env),DAILY_USER_LIMIT),
        env.DB.prepare(`INSERT INTO daily_usage(day,subject,units,updated_at) SELECT ?,?,?,? WHERE changes()=1
          ON CONFLICT(day,subject) DO UPDATE SET units=daily_usage.units+excluded.units, updated_at=excluded.updated_at`)
          .bind(day,DAILY_SUBJECT,reserve,at),
      ]);
      return results[1]?.meta?.changes === 1;
    },
    // The hold is the charge, so there is nothing to release or re-price.
    async settle() { return true; },
  };
}
