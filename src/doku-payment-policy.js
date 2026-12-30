// DOKU-only payment boundary; preserve historical reconciliation records.
export function selectedPaymentProvider(env={}) {
  const raw=env.BOR_PAYMENT_PROVIDER;
  return raw===undefined||raw==='doku'?'doku':null;
}
export function dokuOnlyPaymentBoundary(request,env={}) {
  const path=new URL(request.url).pathname;
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
  const respond=(status,error)=>new Response(JSON.stringify({error}),{status,headers});
  if(path==='/v1.0/debit/notify'||/^\/api\/billing\/(?:dana|midtrans)\/(?:notify|webhook|callback)(?:\/|$)/i.test(path))
    return respond(503,'legacy_payment_reconciliation_required');
  if(path==='/api/billing/checkout'||path==='/checkout'||path==='/checkout/return'||/^\/api\/billing\/(?:dana|midtrans)(?:\/|$)/i.test(path))
    return respond(410,'legacy_payment_provider_retired');
  if(path.startsWith('/api/billing/doku/')&&selectedPaymentProvider(env)!=='doku')
    return respond(503,'payment_provider_unavailable');
  return null;
}
// A stale activation must not silently become unmetered paid inference.
export function dokuCommercialMeteringEnabled(env={}) {
  return env.BOR_DOKU_CREDIT_METERING_ENABLED==='true'||env.DANA_COMMERCIAL_METERING_ENABLED==='true'||
    env.DANA_COMMERCIAL_MODE==='production-authorized-v1';
}
export async function getDokuCommercialTextMeter(env,accountId) {
  if(!dokuCommercialMeteringEnabled(env))return null;
  // Fail closed until DOKU tariff and reservation settlement are validated.
  throw Error('doku_paid_meter_not_released');
}
