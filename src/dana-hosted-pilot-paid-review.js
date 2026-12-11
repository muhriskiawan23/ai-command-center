const readPaid = `SELECT provider_reference, amount_idr FROM dana_pilot_paid_evidence WHERE attempt_id = ?`;
const findPilot = `SELECT r.amount_idr, r.reserved_ms, d.dispatched_ms, o.observed_ms
  FROM dana_pilot_reservation AS r
  JOIN dana_pilot_dispatch AS d USING (attempt_id)
  JOIN dana_pilot_dispatch_observation AS o USING (attempt_id)
  WHERE r.merchant_id = ? AND r.attempt_id = ? AND r.purpose = 'pilot_only' AND r.mode = 'hosted'
    AND o.outcome = 'reference_observed' AND o.provider_reference = ?`;
const insertPaid = `INSERT INTO dana_pilot_paid_evidence
  (attempt_id, provider_reference, amount_idr, paid_ms, recorded_ms) VALUES (?, ?, ?, ?, ?)`;

const result = state => Object.freeze({
  result: state, authorization: 'not_granted', commercialEntitlement: false,
});
const id = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);

function jakartaTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time + 25200000).toISOString().slice(0, 19) === value.slice(0, 19)
    ? time : NaN;
}

// Accept notices from the signature verifier and Query Payment evidence from a
// trusted merchant-scoped adapter injected by the isolated review harness.
export function createHostedPilotPaidReview({mode, db, merchantId, queryPayment, clock = Date.now} = {}) {
  if (mode !== 'isolated-review' || !id(merchantId) || typeof db?.prepare !== 'function' ||
      typeof queryPayment !== 'function' || typeof clock !== 'function') {
    throw new TypeError('Isolated hosted pilot review configuration required');
  }

  return Object.freeze({async record(notice) {
    if (notice?.authenticated !== true || notice.authorization !== 'not_granted' ||
        notice.requiresAuthoritativeQuery !== true || notice.status !== '00' || notice.currency !== 'IDR' ||
        notice.merchantId !== merchantId || !id(notice.orderId) || !id(notice.providerReference)) {
      return result('review_required');
    }
    const {orderId, providerReference} = notice;
    try {
      const pilot = await db.prepare(findPilot).bind(merchantId, orderId, providerReference).first();
      const value = pilot && `${pilot.amount_idr}.00`;
      if (!pilot || notice.amount !== value) return result('review_required');

      const existing = () => db.prepare(readPaid).bind(orderId).first();
      const matches = row => row?.provider_reference === providerReference && row.amount_idr === pilot.amount_idr;
      if (matches(await existing())) return result('paid_evidence_recorded');

      const {httpStatus, payload} = await queryPayment({merchantId, orderId, providerReference});
      const matchAmount = amount => amount?.value === value && amount.currency === 'IDR';
      const paidMs = jakartaTime(payload?.paidTime);
      const recordedMs = clock();
      if (httpStatus !== 200 || payload?.responseCode !== '2005500' || payload.serviceCode !== '54' ||
          payload.latestTransactionStatus !== '00' || payload.originalPartnerReferenceNo !== orderId ||
          payload.originalReferenceNo !== providerReference || !matchAmount(payload.amount) ||
          (payload.transAmount !== undefined && !matchAmount(payload.transAmount)) || !Number.isFinite(paidMs) ||
          paidMs < pilot.dispatched_ms || paidMs >= pilot.reserved_ms + 900000 || !Number.isSafeInteger(recordedMs) ||
          recordedMs < Math.max(paidMs, pilot.observed_ms)) return result('review_required');

      try {
        const write = await db.prepare(insertPaid).bind(orderId, providerReference, pilot.amount_idr, paidMs, recordedMs).run();
        if (write?.success !== true || write.meta?.changes !== 1) return result('review_required');
      } catch {
        return matches(await existing()) ? result('paid_evidence_recorded') : result('review_required');
      }
      return matches(await existing()) ? result('paid_evidence_recorded') : result('review_required');
    } catch {
      return result('review_required');
    }
  }});
}
