// Isolated DANA onboarding boundary. No payments or network; optional read-only QA.
const DANA_SANDBOX_ORIGIN = 'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const commonHeaders = Object.freeze({
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
});
function reply(status, body, extra = {}) {
  return new Response(body, {status, headers: {...commonHeaders, 'content-type':'text/plain; charset=utf-8', ...extra}});
}
function methodNotAllowed(allow) {
  return reply(405, 'Method not allowed.', {'allow':allow});
}
// Fixed, read-only QA probe. Disabled unless an owner-configured digest is present.
// Neither token, database contents, errors, nor query strings are returned or logged.
async function qaAuthorized(request, env) {
  const expected=env?.DANA_SANDBOX_QA_TOKEN_SHA256;
  const auth=request.headers.get('authorization')||'';
  if(typeof expected!=='string'||!/^[0-9a-f]{64}$/.test(expected)||!/^Bearer [0-9a-f]{64}$/.test(auth))return false;
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(auth.slice(7))));
  let diff=0;
  for(let i=0;i<32;i++)diff|=bytes[i]^parseInt(expected.slice(i*2,i*2+2),16);
  return diff===0;
}
function jsonReply(status,data){
  return new Response(JSON.stringify(data),{status,headers:{...commonHeaders,'content-type':'application/json; charset=utf-8'}});
}
async function readiness(request,env,url){
  if(request.method!=='GET'||url.search||!await qaAuthorized(request,env))return reply(404,'Not found.');
  try{
    // Fixed primary-key probes; no arbitrary SQL, tenant lookup or mutation.
    const row=await env.DANA_SANDBOX_DB.prepare(
      "SELECT EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=? AND owner_id=? AND amount_idr=10000) AS invoice_ok, EXISTS(SELECT 1 FROM dana_sandbox_attempts WHERE id=? AND invoice_id=? AND state='reference_bound' AND provider_reference=?) AS attempt_ok, EXISTS(SELECT 1 FROM dana_sandbox_notify_queries q JOIN dana_sandbox_attempts a ON a.id=q.attempt_id AND a.merchant_id=q.merchant_id AND a.client_id=q.client_id AND a.provider_reference=q.provider_reference JOIN dana_sandbox_invoices i ON i.id=a.invoice_id WHERE q.attempt_id=? AND q.provider_reference=? AND q.amount_idr=10000 AND i.amount_idr=q.amount_idr AND q.state='matched_paid_candidate' AND q.notice_status='00' AND a.state='reference_bound' AND a.mode='hosted' AND typeof(q.paid_at_ms)='integer' AND q.paid_at_ms>=max(a.created_at,i.created_at) AND q.paid_at_ms<min(a.expires_at,i.expires_at) AND q.paid_at_ms<=q.claimed_at AND q.completed_at>=q.claimed_at) AS evidence_ok, EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='dana_one_dispatched_attempt_per_invoice' AND tbl_name='dana_sandbox_attempts' AND sql='CREATE UNIQUE INDEX dana_one_dispatched_attempt_per_invoice ON dana_sandbox_attempts(invoice_id) WHERE state IN (''dispatched'',''uncertain'',''reference_bound'')') AS dispatch_fence_ok"
    ).bind('SYNTH-QA-INVOICE-A','SYNTH-QA-OWNER-A','SYNTH-QA-HOSTED-A','SYNTH-QA-INVOICE-A','SYNTH-QA-HREF-A','SYNTH-QA-HOSTED-A','SYNTH-QA-HREF-A').first();
    const ok=row?.invoice_ok===1&&row?.attempt_ok===1&&row?.evidence_ok===1&&row?.dispatch_fence_ok===1;
    return jsonReply(ok?200:503,{ready:ok,synthetic:true,paymentEnabled:false});
  }catch{return jsonReply(503,{ready:false,synthetic:true,paymentEnabled:false});}
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== DANA_SANDBOX_ORIGIN) return reply(404, 'Not found.');
    const path = url.pathname;
    if(path==='/internal/d1-readiness')return readiness(request,env,url);
    if (path === '/health') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return new Response(JSON.stringify({service:'dana-sandbox',phase:'onboarding',paymentEnabled:false,bindingEnabled:false}), {
        status:200, headers:{...commonHeaders,'content-type':'application/json; charset=utf-8'}
      });
    }
    if (path === '/v1.0/debit/notify') {
      if (request.method !== 'POST') return methodNotAllowed('POST');
      // Never acknowledge a payment until signature verification, authoritative
      // status and atomic durable settlement have been implemented and reviewed.
      return reply(503, 'Payment notification processing is not enabled.');
    }
    if (path === '/v1.0/auth/redirect') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      // Binding is out of scope; never reflect or exchange authCode/state.
      return reply(403, 'Account binding is not enabled.');
    }
    if (path === '/checkout/return') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return reply(200, 'Sandbox checkout return. Payment has not been verified. No package or credits have been activated.');
    }
    return reply(404, 'Not found.');
  }
};
