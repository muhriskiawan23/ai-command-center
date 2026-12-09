// Isolated D1-compatible candidate. No routes, provider calls or credits.
import {buildDanaOrder} from './dana-payment-contracts.js';
const id=(x,n=64)=>typeof x==='string'&&x.length>=1&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const validTime=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
function check(ok){if(!ok)throw new Error('Sandbox order journal rejected');}
const blocked=()=>Object.freeze({result:'blocked',authorization:'not_granted'});
function changed(r){return r?.meta?.changes===1;}
const SELECT="SELECT a.* FROM dana_sandbox_attempts a JOIN dana_sandbox_invoices i ON i.id=a.invoice_id WHERE a.id=? AND a.invoice_id=? AND i.owner_id=? AND a.merchant_id=? AND a.client_id=?";
export function createDanaOrderJournal({db,merchantId,clientId}){
 check(db&&typeof db.prepare==='function'&&id(merchantId)&&id(clientId,36));
 function scope(s){check(s&&id(s.attemptId)&&id(s.invoiceId)&&id(s.ownerId));return [s.attemptId,s.invoiceId,s.ownerId,merchantId,clientId];}
 const read=async s=>db.prepare(SELECT).bind(...scope(s)).first();
 return Object.freeze({
  // Only trusted server catalog/quote code may create these synthetic invoices.
  async registerInvoice({invoiceId,ownerId,amountIdr,expiresAtMs,nowMs}){
   check(id(invoiceId)&&id(ownerId)&&Number.isSafeInteger(amountIdr)&&amountIdr>0&&validTime(nowMs)&&validTime(expiresAtMs)&&expiresAtMs>nowMs&&expiresAtMs-nowMs<=86400000);
   await db.prepare("INSERT INTO dana_sandbox_invoices VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING").bind(invoiceId,ownerId,amountIdr,expiresAtMs,nowMs).run();
   const i=await db.prepare("SELECT id FROM dana_sandbox_invoices WHERE id=? AND owner_id=? AND amount_idr=? AND expires_at=? AND created_at=?").bind(invoiceId,ownerId,amountIdr,expiresAtMs,nowMs).first();
   return i?Object.freeze({result:'invoice_recorded',authorization:'not_granted'}):blocked();
  },
  async admit({invoiceId,ownerId,order,externalId,channelId,nowMs}){
   const o=structuredClone(order);
   check(o&&o.merchantId===merchantId&&o.clientId===clientId&&o.providerReference===undefined&&id(invoiceId)&&id(ownerId)&&id(externalId,36)&&id(channelId,5)&&validTime(nowMs));
   // Persist only the allowed order fields; never arbitrary caller metadata or secrets.
   const snapshot={provider:o.provider,environment:o.environment,mode:o.mode,orderId:o.orderId,merchantId,clientId,amountIdr:o.amountIdr,currency:o.currency,expiresAtMs:o.expiresAtMs,...(o.mode==='hosted'?{mcc:o.mcc,...(o.storeId!==undefined?{storeId:o.storeId}:{})}:{storeId:o.storeId})};
   const d=buildDanaOrder(snapshot,nowMs);
   const body=JSON.stringify(snapshot),day=new Date(nowMs+25200000).toISOString().slice(0,10);
   const s={attemptId:snapshot.orderId,invoiceId,ownerId};
   try{
    await db.prepare("INSERT INTO dana_sandbox_attempts(id,invoice_id,merchant_id,client_id,mode,external_day,external_id,channel_id,order_snapshot,request_body,request_path,expires_at,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM dana_sandbox_invoices WHERE id=? AND owner_id=? AND amount_idr=? AND expires_at=? AND created_at<=? AND expires_at>? ON CONFLICT(id) DO NOTHING")
      .bind(snapshot.orderId,invoiceId,merchantId,clientId,snapshot.mode,day,externalId,channelId,body,d.rawBody,d.path,snapshot.expiresAtMs,nowMs,nowMs,invoiceId,ownerId,snapshot.amountIdr,snapshot.expiresAtMs,nowMs,nowMs).run();
   }catch{return blocked();}
   const a=await read(s);
   if(!a||a.order_snapshot!==body||a.request_body!==d.rawBody||a.request_path!==d.path||a.external_day!==day||a.external_id!==externalId||a.channel_id!==channelId)return blocked();
   return Object.freeze({result:'attempt_recorded',state:a.state,authorization:'not_granted'});
  },
  async claimDispatch({attemptId,invoiceId,ownerId,nowMs}){
   check(validTime(nowMs));const s={attemptId,invoiceId,ownerId};const args=scope(s);
   // Compare-and-set before any network activity. No second dispatch claim even on crash.
   const r=await db.prepare("UPDATE dana_sandbox_attempts SET state='dispatched',updated_at=? WHERE id=? AND invoice_id=? AND merchant_id=? AND client_id=? AND state='prepared' AND created_at<=? AND expires_at>? AND EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=? AND owner_id=?) AND NOT EXISTS(SELECT 1 FROM dana_sandbox_attempts other WHERE other.invoice_id=? AND other.id<>? AND other.state<>'prepared')")
     .bind(nowMs,args[0],args[1],merchantId,clientId,nowMs,nowMs,invoiceId,ownerId,invoiceId,attemptId).run();
   if(!changed(r))return blocked();
   const a=await read(s);
   if(!a||a.state!=='dispatched')return blocked();
   return Object.freeze({result:'dispatch_claimed',order:Object.freeze(JSON.parse(a.order_snapshot)),externalId:a.external_id,channelId:a.channel_id,requestBody:a.request_body,requestPath:a.request_path,authorization:'not_granted'});
  },
  async recordCreateCandidate({attemptId,invoiceId,ownerId,candidate,nowMs}){
   check(validTime(nowMs));const s={attemptId,invoiceId,ownerId};const args=scope(s);const c=structuredClone(candidate);
   if(!c||c.result!=='order_reference_candidate'||c.authorization!=='not_granted'||c.requiresDurableBinding!==true||c.orderId!==attemptId||!id(c.providerReference))return blocked();
   // Only the trusted transport result may be supplied, never browser JSON.
   try{
    await db.prepare("UPDATE dana_sandbox_attempts SET state='reference_bound',provider_reference=?,updated_at=? WHERE id=? AND invoice_id=? AND merchant_id=? AND client_id=? AND mode=? AND state='dispatched' AND updated_at<=? AND EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=? AND owner_id=?)")
      .bind(c.providerReference,nowMs,args[0],args[1],merchantId,clientId,c.mode,nowMs,invoiceId,ownerId).run();
   }catch{return blocked();}
   const a=await read(s);
   return a&&a.state==='reference_bound'&&a.provider_reference===c.providerReference&&a.mode===c.mode?Object.freeze({result:'reference_bound',authorization:'not_granted'}):blocked();
  },
  async markUncertain({attemptId,invoiceId,ownerId,nowMs}){
   check(validTime(nowMs));const args=scope({attemptId,invoiceId,ownerId});
   const r=await db.prepare("UPDATE dana_sandbox_attempts SET state='uncertain',updated_at=? WHERE id=? AND invoice_id=? AND merchant_id=? AND client_id=? AND state='dispatched' AND updated_at<=? AND EXISTS(SELECT 1 FROM dana_sandbox_invoices WHERE id=? AND owner_id=?)")
     .bind(nowMs,args[0],args[1],merchantId,clientId,nowMs,invoiceId,ownerId).run();
   return changed(r)?Object.freeze({result:'manual_reconciliation_required',authorization:'not_granted'}):blocked();
  }
 });
}
