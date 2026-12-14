import {getDanaCommercialAccountContext} from './dana-commercial-notify-runtime.js';
import {danaCommercialCheckoutEnabled} from './dana-commercial-metering.js';
import {BOR_OFFICIAL_PLAN_PRICES,BOR_TOPUP_PRICE_CANDIDATE,topupPurchasesApproved} from './official-plan-catalog.js';
import {danaCommercialOrigin,danaTestOwnerAllowed} from './dana-commercial-origin.js';
const checkoutPath = '/checkout';
const returnPath = '/checkout/return';
const invoiceId = /^[a-z0-9]{32}$/;
const ownerId = /^\d{6,64}$/;
const rupiah = new Intl.NumberFormat('id-ID', {style:'currency',currency:'IDR',maximumFractionDigits:0});

const statusQuery = `
 SELECT i.invoice_id, i.sku, i.amount_idr, i.expires_ms,
  CASE
   WHEN EXISTS(SELECT 1 FROM dana_ledger_reversal v WHERE v.invoice_id=i.invoice_id) THEN 'reversed'
   WHEN EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=i.invoice_id) THEN 'held'
   WHEN EXISTS(SELECT 1 FROM bor_commercial_credit_lots t WHERE t.order_id=i.invoice_id AND t.user_id=i.owner_id AND t.sku=i.sku) THEN 'settled'
   WHEN EXISTS(SELECT 1 FROM dana_review_unpaid_closure x WHERE x.invoice_id=i.invoice_id)
     OR EXISTS(SELECT 1 FROM dana_review_unsent_closure x WHERE x.invoice_id=i.invoice_id) THEN 'closed'
   WHEN i.expires_ms<=?1 THEN 'expired'
   ELSE 'pending'
  END AS status
 FROM dana_review_invoice i
 WHERE i.owner_id=?2 AND i.merchant_id=?3 AND i.client_id=?4 AND (?5 IS NULL OR i.invoice_id=?5)
 ORDER BY i.issued_ms DESC, i.invoice_id DESC LIMIT 1
`;

const states = Object.freeze({
 pending: ['Pembayaran sedang diverifikasi', 'Buka status lagi setelah menyelesaikan pembayaran. Hindari membayar ulang order yang sama.'],
 expired: ['Waktu pembayaran sudah lewat', 'Jika saldo sudah terpotong, tunggu verifikasi atau hubungi dukungan sebelum membuat pembayaran baru.'],
 settled: ['Pembayaran terverifikasi', 'Pembayaran sudah dicatat. Perpanjangan akan aktif sesuai jadwal paket.'],
 held: ['Pembayaran sedang diperiksa', 'Hubungi dukungan jika status ini berlanjut.'],
 reversed: ['Pembayaran dikembalikan atau dibatalkan', 'Hubungi dukungan jika perlu memeriksa pengembalian dana.'],
 closed: ['Pesanan ditutup', 'Buka checkout untuk memulai pesanan baru.'],
 none: ['Belum ada pembayaran', 'Status hanya menampilkan invoice yang tersedia pada akun ini.'],
 unavailable: ['Status belum tersedia', 'Silakan muat ulang halaman sebelum mencoba pembayaran lain.']
});

const styles = `
 :root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif}
 body{margin:0;padding:24px;background:Canvas;color:CanvasText}
 main{max-width:36rem;margin:6vh auto;border:1px solid color-mix(in srgb,CanvasText 24%,transparent);border-radius:20px;padding:clamp(20px,5vw,36px)}
 h1{font-size:clamp(1.65rem,5vw,2.2rem);line-height:1.17;margin:.65em 0 .4em}
 fieldset{border:0;padding:0;margin:1.1rem 0}legend{font-weight:650;margin-bottom:.35em}
 label{display:block;margin:.4em 0;padding:.6em;border:1px solid color-mix(in srgb,CanvasText 24%,transparent);border-radius:8px}
 button{border:0;border-radius:9px;padding:.7rem 1.15rem;background:#1853c8;color:white;font:inherit;font-weight:650;cursor:pointer}
 button:disabled{opacity:.6;cursor:wait}a{color:LinkText}img{max-width:100%;height:auto}
 nav{display:flex;gap:1rem;flex-wrap:wrap;margin-top:1.4rem}small{color:GrayText}
`;
const checkoutScript = `
 const form=document.querySelector('form');
 const feedback=document.querySelector('#feedback');
 const paymentImage=document.querySelector('#payment-image');
 const statusLink=document.querySelector('#payment-status');
 const button=form.querySelector('button');
 let upgrade=null;
 form.addEventListener('change',()=>{
  upgrade=null;
  button.textContent='Lanjut ke pembayaran';
 });
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  button.disabled=true;
  paymentImage.hidden=true;
  feedback.textContent='Menyiapkan pembayaran…';
  try{
   const fields=new FormData(form);
   if(upgrade&&upgrade.expiresAtMs<=Date.now())upgrade=null;
   const order={sku:fields.get('sku'),paymentMode:fields.get('paymentMode')};
   if(upgrade&&order.sku==='pro')order.upgradeOfferId=upgrade.id;
   const response=await fetch('/api/billing/checkout',{
    method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',
    body:JSON.stringify(order)
   });
   const data=await response.json();
   if(typeof data.invoiceId==='string'&&/^[a-z0-9]{32}$/.test(data.invoiceId)){
    statusLink.href='/checkout/return?invoice='+data.invoiceId;
   }
   if(!response.ok){
    const amount=new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0});
    if(data.error==='upgrade_confirmation_required'&&/^[a-f0-9]{32}$/.test(data.upgradeOfferId)&&
       Number.isSafeInteger(data.estimateIdr)&&Number.isSafeInteger(data.expiresAtMs)){
     upgrade={id:data.upgradeOfferId,expiresAtMs:data.expiresAtMs};
     const price=amount.format(data.estimateIdr);
     feedback.textContent='Total upgrade ke Pro '+price+'. Paket Pro berlaku 30 hari sejak settlement.';
     button.textContent='Bayar upgrade '+price;
     return;
    }
    upgrade=null;
    button.textContent='Lanjut ke pembayaran';
    feedback.textContent=data.error==='upgrade_unavailable'&&Number.isSafeInteger(data.estimateIdr)?
     'Estimasi upgrade ke Pro '+amount.format(data.estimateIdr)+'. Pembayaran upgrade belum dibuka.':
     data.error==='upgrade_requires_review'?'Upgrade ke Pro belum bisa dihitung. Periksa status paket atau pembayaran yang sedang berjalan.':
     response.status===401?'Sesi berakhir. Masuk lagi ke BOR AI.':
     response.status===409?'Periksa status pesanan sebelum mencoba lagi.':'Pembayaran belum dapat disiapkan. Periksa status sebelum mencoba lagi.';
    return;
   }
   if(data.paymentMode==='hosted'){
    const payment=new URL(data.checkoutUrl);
    if(payment.origin!=='https://m.dana.id'||payment.username||payment.password||payment.hash)throw Error('checkout URL');
    window.location.assign(payment.href);
    return;
   }
   if(data.paymentMode!=='qris'||typeof data.qrImage!=='string'||!/^data:image\/gif;base64,[A-Za-z0-9+/=]+$/.test(data.qrImage))throw Error('QR');
   paymentImage.src=data.qrImage;
   paymentImage.hidden=false;
   const price = new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(data.priceIdr);
   feedback.textContent='Pindai QR ini dengan aplikasi pembayaran. Total '+price+'. Setelah membayar, buka status pembayaran.';
  }catch{
   feedback.textContent='Status permintaan belum diketahui. Periksa status pembayaran sebelum mencoba lagi.';
  }finally{
   button.disabled=false;
  }
 });
`.replace('image/gif','image\\/gif');

function render(request, title, body, {status=200, script=''}={}) {
 const nonce = crypto.randomUUID();
 const headers = {
  'Content-Type':'text/html; charset=utf-8',
  'Cache-Control':'private, no-store',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; img-src data:; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'"
 };
 const html = '<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>'+title+' | BOR AI</title><style nonce="'+nonce+'">'+styles+'</style><main><strong>BOR AI</strong><h1>'+title+'</h1>'+body+
  '</main>'+(script?'<script nonce="'+nonce+'">'+script+'</script>':'')+'</html>';
 return new Response(request.method==='HEAD'?null:html,{status,headers});
}
const home = '<a href="/">Kembali ke BOR AI</a>';
const checkoutForm = (qrAvailable,topupAvailable) => {
 const plans = Object.entries(BOR_OFFICIAL_PLAN_PRICES).map(([sku,plan],index)=>
  '<label><input type="radio" name="sku" value="'+sku+'" '+(index===0?'checked':'')+'> '+(sku==='basic'?'Basic':'Pro')+
  ' · '+rupiah.format(Number(plan.priceIdr))+' / '+plan.periodDays+' hari · '+plan.credits+' kredit</label>').join('');
 const qrChoice = qrAvailable?'<label><input type="radio" name="paymentMode" value="qris"> QRIS</label>':'';
 const topup=BOR_TOPUP_PRICE_CANDIDATE;
 const topupChoice=topupAvailable?'<label><input type="radio" name="sku" value="topup"> Top-up · '+rupiah.format(Number(topup.priceIdr))+
  ' · '+topup.credits+' kredit / '+topup.expiryDays+' hari</label>':'';
 return '<form><fieldset><legend>Paket</legend>'+plans+topupChoice+'</fieldset><fieldset><legend>Metode pembayaran</legend>'+
  '<label><input type="radio" name="paymentMode" value="hosted" checked> DANA</label>'+qrChoice+
  '</fieldset><button type="submit">Lanjut ke pembayaran</button></form><p id="feedback" role="status"></p>'+
  '<img id="payment-image" alt="Kode pembayaran QRIS" hidden><nav><a id="payment-status" href="/checkout/return">Status pembayaran</a>'+home+'</nav>';
};

export async function handleDanaCommercialPages(request, env, {getSession}) {
 const url = new URL(request.url);
 if (url.origin!==danaCommercialOrigin(env)||![checkoutPath,returnPath].includes(url.pathname)||env.DANA_COMMERCIAL_MODE!=='production-authorized-v1') return null;
 if (request.method!=='GET'&&request.method!=='HEAD') return new Response(null,{status:405,headers:{Allow:'GET, HEAD','Cache-Control':'no-store'}});
 const creating = url.pathname===checkoutPath;
 if (creating && !danaCommercialCheckoutEnabled(env)) {
  return render(request,'Checkout belum tersedia','<p>Silakan kembali nanti.</p><nav>'+home+'</nav>',{status:503});
 }
 try {
  const current = (await getSession(request,env))?.id;
  if(typeof current!=='string'||!ownerId.test(current)){
   return render(request,'Masuk ke akun BOR AI','<p>Masuk untuk membuka checkout atau memeriksa invoice akunmu.</p><nav>'+home+'</nav>',{status:401});
  }
  if(creating){
   if(!danaTestOwnerAllowed(env,current)){
    return render(request,'Checkout tidak tersedia untuk akun ini','<nav>'+home+'</nav>',{status:403});
   }
   return render(request,'Checkout',checkoutForm(typeof env.DANA_PRODUCTION_STORE_ID==='string'&&env.DANA_PRODUCTION_STORE_ID.length>0,topupPurchasesApproved(env)),{script:checkoutScript});
  }
  const selected = url.searchParams.get('invoice');
  if(selected!==null&&(!invoiceId.test(selected)||url.searchParams.getAll('invoice').length!==1)){
   return render(request,'Invoice tidak tersedia','<nav>'+home+'</nav>',{status:404});
  }
  const {db,merchantId,clientId}=await getDanaCommercialAccountContext(env);
  const row=await db.prepare(statusQuery).bind(Date.now(),current,merchantId,clientId,selected).first();
  if((await getSession(request,env))?.id!==current){
   return render(request,'Sesi berakhir','<nav>'+home+'</nav>',{status:401});
  }
  if(selected&&!row) return render(request,'Invoice tidak tersedia','<nav>'+home+'</nav>',{status:404});
  if(row&&(!invoiceId.test(row.invoice_id)||!(Object.hasOwn(BOR_OFFICIAL_PLAN_PRICES,row.sku)||row.sku==='topup')||!Object.hasOwn(states,row.status)||!Number.isSafeInteger(row.amount_idr)||row.amount_idr<=0)){
   throw Error('invalid invoice readback');
  }
  const [title,defaultDescription]=states[row?.status??'none'];
  const labels={basic:'Basic',pro:'Pro',topup:'Top-up kredit'};
  const description=row?.sku==='topup'&&row.status==='settled'?'Kredit top-up tercatat dan berlaku 365 hari sejak settlement.':defaultDescription;
  const details=row?'<p><small>Invoice '+row.invoice_id+'</small><br>'+labels[row.sku]+' · '+rupiah.format(row.amount_idr)+'</p>':'';
  const statusHref=returnPath+(row?'?invoice='+row.invoice_id:'');
  return render(request,title,'<p role="status">'+description+'</p>'+details+'<nav><a href="'+statusHref+'">Perbarui status</a>'+home+'</nav>');
 }catch{
  return render(request,states.unavailable[0],'<p>'+states.unavailable[1]+'</p><nav>'+home+'</nav>',{status:503});
 }
}
