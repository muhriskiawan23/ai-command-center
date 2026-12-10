// Offline production endpoint registration preflight. Not an HTTP receiver.
export const FINISH_NOTIFY_PATH = '/v1.0/debit/notify';
export function assessDanaProductionRegistration(input = {}) {
  const blockers = [];
  let url;
  try { url = new URL(input.finishPayment); } catch {}
  if (!url || url.origin !== 'https://app.getborai.com' ||
      url.pathname !== FINISH_NOTIFY_PATH || url.search || url.hash ||
      url.username || url.password || input.finishPayment !== url.href) {
    blockers.push('unapproved_finish_payment_url');
  }
  if (input.accountBinding !== false) blockers.push('binding_scope_unconfirmed');
  if (input.finishRedirect !== undefined && input.finishRedirect !== '') blockers.push('redirect_requires_separate_review');
  // This candidate has no production receiver or settlement wiring.
  // Never accept caller assertions as evidence of deployment or approval.
  blockers.push('production_receiver_not_implemented', 'production_settlement_not_validated', 'release_approval_required');
  return Object.freeze({ready:false, authorization:'not_granted', blockers:Object.freeze(blockers)});
}
