// Read-only isolated review status, never proof of a real commercial payment.
import {handleDanaRegistrationPreflight} from './dana-registration-preflight-routes.js';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(v);
const sql=`SELECT EXISTS(SELECT 1 FROM dana_review_hold h WHERE h.invoice_id=i.invoice_id) AS held,
 EXISTS(SELECT 1 FROM dana_review_settlement s JOIN dana_review_grant g ON g.invoice_id=s.invoice_id
 WHERE s.invoice_id=i.invoice_id AND s.owner_id=i.owner_id AND g.owner_id=i.owner_id
 AND s.sku=i.sku AND s.merchant_id=i.merchant_id AND s.provider_reference=i.provider_reference AND g.grant_units=i.grant_units) AS recorded
 FROM dana_review_invoice i WHERE i.owner_id=? AND i.merchant_id=? AND i.client_id=?
 ORDER BY i.issued_ms DESC,i.invoice_id DESC LIMIT 1`;
const messages={none:'Tidak ada invoice uji pada akun ini',pending:'Invoice uji terbaru belum terverifikasi',held:'Invoice uji terbaru memerlukan pemeriksaan',recorded:'Settlement uji tercatat — bukan pembayaran live',unavailable:'Status belum dapat diperiksa. Silakan refresh kembali.',signed_out:'Masuk ke akun BOR AI untuk memeriksa status'};
export async function handleDanaReviewReturn(request,env,{getSession}={}){
 const url=new URL(request.url);
 if(url.origin!=='https://app.getborai.com'||url.pathname!=='/checkout/return'||request.method!=='GET'||env?.DANA_REGISTRATION_PREFLIGHT_MODE!=='isolated-review'||env?.DANA_REVIEW_STATUS_MODE!=='isolated-review')return null;
 const base=handleDanaRegistrationPreflight(request,env);
 let state='unavailable';
 try{
  const db=env.DANA_REVIEW_DB,merchant=env.DANA_REVIEW_MERCHANT_ID,client=env.DANA_REVIEW_CLIENT_ID;
  if(!db?.prepare||db===env.DB||!id(merchant)||!id(client)||typeof getSession!=='function'||typeof env.CHAT_LIMITER?.limit!=='function')throw Error('Unavailable');
  const owner=(await getSession(request,env))?.id;
  if(!id(owner))state='signed_out';
  else{
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner));
   const key='dana-review-return:'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
   if((await env.CHAT_LIMITER.limit({key}))?.success!==true)throw Error('Unavailable');
   if((await getSession(request,env))?.id!==owner)throw Error('Unavailable');
   const row=await db.prepare(sql).bind(owner,merchant,client).first();
   if((await getSession(request,env))?.id!==owner)throw Error('Unavailable');
   if(row===null)state='none';
   else if([0,1].includes(row?.held)&&[0,1].includes(row?.recorded))state=row.held?'held':row.recorded?'recorded':'pending';
  }
 }catch{/* Fail closed without exposing database or session details. */}
 const html=(await base.text()).replace('Status: Belum terverifikasi','Status: '+messages[state]);
 return new Response(html,{status:200,headers:base.headers});
}
