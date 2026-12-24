// Server-side checkout selector. It controls NEW checkout only. It must never
// control notification processing, reconciliation, account reads or metering.
export const PAYMENT_PROVIDER_ENV = 'BOR_PAYMENT_PROVIDER';
export function selectedPaymentProvider(env={}) {
  const value=env[PAYMENT_PROVIDER_ENV];
  return value==='dana'||value==='midtrans'?value:'off';
}
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
const json=(status,body,extra={})=>new Response(JSON.stringify(body),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8',...extra}});
const page=(status,title,description,method)=>new Response(method==='HEAD'?null:`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | BOR AI</title><main><h1>${title}</h1><p>${description}</p><p><a href="/">Kembali ke BOR AI</a></p></main></html>`,{status,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
export const MIDTRANS_RETURN_PATH='/checkout/midtrans/return';
export const MIDTRANS_ERROR_PATH='/checkout/midtrans/error';
export const MIDTRANS_NOTIFICATION_PATH='/api/billing/midtrans/notify';
// Midtrans production is intentionally unavailable until its commercial journal,
// settlement, metering and reversal adapters are reviewed and implemented.
// No environment variable alone can turn the sandbox into real checkout.
export async function routePaymentCheckout(request,env,{danaOrigin,danaCheckout,danaPage}={}) {
  const url=new URL(request.url);
  const appOrigin='https://app.getborai.com';
  if(url.origin===appOrigin&&[MIDTRANS_RETURN_PATH,MIDTRANS_ERROR_PATH].includes(url.pathname)) {
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
    // Ignore all query parameters. Redirects are not authoritative evidence.
    return page(200,'Status pembayaran belum terverifikasi','Halaman ini tidak mengonfirmasi pembayaran. Jangan membayar ulang sebelum status diperiksa.',request.method);
  }
  if(url.origin===appOrigin&&url.pathname===MIDTRANS_NOTIFICATION_PATH) {
    if(request.method!=='POST')return json(405,{error:'method_not_allowed'},{Allow:'POST'});
    return json(503,{error:'notification_processing_unavailable'});
  }
  if(!['/checkout','/api/billing/checkout'].includes(url.pathname)||(url.origin!==appOrigin&&url.origin!==danaOrigin))return null;
  const provider=selectedPaymentProvider(env);
  const isApi=url.pathname==='/api/billing/checkout';
  if(isApi&&request.method!=='POST')return json(405,{error:'method_not_allowed'},{Allow:'POST'});
  if(!isApi&&!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
  if(provider==='dana'&&url.origin===danaOrigin) {
    const handler=isApi?danaCheckout:danaPage;
    if(typeof handler==='function'){
      const response=await handler(request,env);
      if(response instanceof Response)return response;
    }
  }
  // Off, unknown, and currently unsupported Midtrans production fail closed.
  // No automatic retry with the other provider (ambiguous charge risk).
  return isApi?json(503,{error:'checkout_unavailable'}):page(503,'Checkout belum tersedia','Silakan kembali nanti.',request.method);
}
