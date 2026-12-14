// Isolated registration preflight. No provider calls or entitlement writes.
const origin='https://app.getborai.com';
const headers={'content-type':'text/plain; charset=utf-8','cache-control':'private, no-store, max-age=0','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-frame-options':'DENY','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
const reply=(status,body,extra={})=>new Response(body,{status,headers:{...headers,...extra}});
const returnPage=`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Verifikasi pembayaran | BOR AI</title><style>html{color-scheme:light dark}body{margin:0;padding:24px;font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:85vh}main{max-width:440px;width:100%;box-sizing:border-box;border:1px solid #8886;border-radius:20px;padding:24px;text-align:center}h1{font-size:1.45rem}p{line-height:1.6}.status{border:1px solid #8886;border-radius:12px;padding:12px}a{display:block;padding:13px;margin:12px 0;border:1px solid currentColor;border-radius:10px;text-decoration:none;font-weight:600}a:focus-visible{outline:3px solid;outline-offset:3px}small{line-height:1.5}</style></head><body><main><strong>BOR AI</strong><h1>Memverifikasi pembayaran</h1><p class="status" role="status">Status: Belum terverifikasi</p><p>Paket dan kredit hanya diaktifkan setelah pembayaran terverifikasi. Jangan membayar ulang hanya karena halaman ini belum diperbarui.</p><p>Jika koneksi lambat atau halaman mengalami kendala, muat ulang halaman.</p><a href="/checkout/return">Refresh Status</a><a href="/">Kembali ke BOR AI</a><small>Halaman ini belum terhubung ke status transaksi live. Refresh tidak membuat pesanan atau pembayaran baru.</small></main></body></html>`;
export function handleDanaRegistrationPreflight(request,env){
 const url=new URL(request.url);
 if(url.origin!==origin||!['/checkout/return','/v1.0/debit/notify'].includes(url.pathname))return null;
 if(env?.DANA_REGISTRATION_PREFLIGHT_MODE!=='isolated-review')return null;
 if(url.pathname==='/checkout/return'){
  if(!['GET','HEAD'].includes(request.method))return reply(405,null,{allow:'GET, HEAD'});
  // Static status only: never reflect query parameters or infer payment status.
  return reply(200,request.method==='HEAD'?null:returnPage,{'content-type':'text/html; charset=utf-8'});
 }
 if(request.method!=='POST')return reply(405,null,{allow:'POST'});
 // Never acknowledge a provider notification or persist an unauthenticated body.
 return reply(503,'Payment notification processing is not enabled.');
}
