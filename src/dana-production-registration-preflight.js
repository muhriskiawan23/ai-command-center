// Offline production endpoint registration preflight. Not an HTTP receiver.
export const FINISH_NOTIFY_PATH = '/v1.0/debit/notify';
export const FINISH_PAYMENT_URL = 'https://app.getborai.com' + FINISH_NOTIFY_PATH;

export function assessDanaProductionRegistration(input = {}) {
  const blockers = [];
  if (input.finishPayment !== FINISH_PAYMENT_URL) {
    blockers.push('unapproved_finish_payment_url');
  }
  if (input.accountBinding !== false) blockers.push('binding_scope_unconfirmed');
  if (input.finishRedirect !== undefined && input.finishRedirect !== '') blockers.push('redirect_requires_separate_review');
  // The receiver is available for isolated review. Registration requires an
  // independently verified live route and approved settlement wiring.
  blockers.push('production_receiver_not_live', 'production_settlement_not_validated', 'release_approval_required');
  return Object.freeze({ready:false, authorization:'not_granted', blockers:Object.freeze(blockers)});
}
