// Checkout URLs may contain bearer-like tokens. Encrypt them at rest and bind to the order owner.
import {validateDokuProductionCheckoutUrl} from './doku-production-client.js';
const utf=new TextEncoder(),dec=new TextDecoder();
const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
export function createProductionLinkStore(db,secret){
 const key=async()=>{
  const hmac=await crypto.subtle.importKey('raw',utf.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const derived=await crypto.subtle.sign('HMAC',hmac,utf.encode('BOR production checkout link v1'));
  return crypto.subtle.importKey('raw',derived,'AES-GCM',false,['encrypt','decrypt']);
 };
 const aad=(invoice,account)=>utf.encode(JSON.stringify([invoice,account]));
 return {
  async put(order,url){
   if(typeof url!=='string'||!url||url.length>2048)return;
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(order.invoiceId,order.accountId)},await key(),utf.encode(url));
   const result=await db.prepare('INSERT OR IGNORE INTO doku_production_checkout_link(invoice_id,sealed) VALUES(?,?)').bind(order.invoiceId,encode(iv)+'.'+encode(ciphertext)).run();
   if(result.success!==true)throw Error('checkout link storage unavailable');
  },
  async get(row,now){
   if(!row||row.status!=='pending'||now<row.created_at_ms||now-row.created_at_ms>=3600000)return;
   const stored=await db.prepare('SELECT sealed FROM doku_production_checkout_link WHERE invoice_id=?').bind(row.invoice_id).first();
   if(!stored)return;
   try{
    const [iv,ct]=stored.sealed.split('.');
    const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:aad(row.invoice_id,row.account_id)},await key(),decode(ct));
    return validateDokuProductionCheckoutUrl(dec.decode(bytes));
   }catch{return;}
  }
 };
}
