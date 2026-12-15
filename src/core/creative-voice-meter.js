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

export function voiceFeatures(env) {
  const enabled = env.BOR_CREATIVE_VOICE_ENABLED === 'true' &&
    env.BOR_VOICE_LEGACY_RECONCILED === 'true' &&
    env.DANA_COMMERCIAL_MODE === 'production-authorized-v1' &&
    Boolean(env.DANA_COMMERCIAL_DB && typeof env.BOR_VOICE_OPENAI_API_KEY === 'string' && env.BOR_VOICE_OPENAI_API_KEY.trim());
  return {
    speech: enabled && env.BOR_OPENAI_SPEECH_ENABLED === 'true',
    transcribe: enabled && env.BOR_OPENAI_TRANSCRIBE_ENABLED === 'true',
  };
}

export function measuredVoiceCost(kind, usage) {
  if (kind === 'speech') {
    const { text_tokens: input, cached_tokens: cached } = usage.input_token_details;
    const { audio_tokens: audio, text_tokens: text } = usage.output_token_details;
    // Costs below are tenths or hundredths of a micro-USD per token.
    return Number((60n * BigInt(input - cached) + 6n * BigInt(cached) +
      2000n * BigInt(audio) + 240n * BigInt(text) + 99n) / 100n);
  }
  // GPT-Transcribe is billed by duration. A token-only receipt can't be priced.
  if (usage?.type !== 'duration') return null;
  return Math.ceil(usage.seconds * 75);
}

export async function createVoiceMeter(env, ownerId, kind, requestId, clock = Date.now) {
  if (!Object.hasOwn(models,kind) || !voiceFeatures(env)[kind] || typeof ownerId !== 'string' || !ownerIdPattern.test(ownerId) ||
      !requestPattern.test(requestId)) return null;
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
