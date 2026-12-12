import {getDanaCommercialAccountContext,getDanaCommercialContext} from './dana-commercial-notify-runtime.js';
import {createDanaProductionInvoiceAdapter} from './dana-production-invoice-adapter.js';
import {commercialCreditProduct,topupPurchasesApproved} from './official-plan-catalog.js';
import qrcode from 'qrcode-generator';
import {getDanaCommercialUpgradePreview} from './dana-upgrade-review-quote.js';
import {danaCommercialCheckoutEnabled} from './dana-commercial-metering.js';

const checkoutOrigin='https://app.getborai.com';
const checkoutPath='/api/billing/checkout';
const headers={
 'content-type':'application/json; charset=utf-8',
 'cache-control':'private, no-store',
 'referrer-policy':'no-referrer',
 'x-content-type-options':'nosniff'
};
const respond=(status,result,other={})=>new Response(JSON.stringify(result),{status,headers:{...headers,...other}});
const ownerId=value=>typeof value==='string'&&/^\d{6,64}$/.test(value);

export async function handleDanaCommercialCheckout(request,env,{getSession,sameOrigin,readJsonRequest}){
 const url=new URL(request.url);
 if(url.origin!==checkoutOrigin||url.pathname!==checkoutPath)return null;
 if(!danaCommercialCheckoutEnabled(env)){
  return respond(404,{error:'checkout_unavailable'});
 }
 if(request.method!=='POST')return respond(405,{error:'method_not_allowed'},{allow:'POST'});
 if(url.search||!sameOrigin(request))return respond(403,{error:'checkout_forbidden'});
 try{
  const owner=(await getSession(request,env))?.id;
  if(!ownerId(owner))return respond(401,{error:'authentication_required'});
  const keyBytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(owner));
  const limitKey='dana-commercial-checkout:'+Array.from(new Uint8Array(keyBytes),x=>x.toString(16).padStart(2,'0')).join('');
  const admission=await env.CHAT_LIMITER?.limit({key:limitKey});
  if(admission?.success===false)return respond(429,{error:'rate_limited'});
  if(admission?.success!==true)return respond(503,{error:'checkout_unavailable'});
  const parsed=await readJsonRequest(request,512);
  if(parsed.error)return respond(parsed.error.status,{error:'invalid_checkout_body'});
  const body=parsed.body;
  const topupApproved=topupPurchasesApproved(env);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==2||
     !(['basic','pro'].includes(body.sku)||(body.sku==='topup'&&topupApproved))||!['hosted','qris'].includes(body.paymentMode)){
   return respond(400,{error:'invalid_checkout_body'});
  }

  const stillAuthorized=async()=>(await getSession(request,env))?.id===owner;
  if(body.sku==='pro'){
   const account=await getDanaCommercialAccountContext(env);
   const estimate=await getDanaCommercialUpgradePreview(account,owner,Date.now());
   if(!await stillAuthorized())return respond(401,{error:'authentication_required'});
   if(estimate)return respond(409,estimate);
  }

  // A commercial quote needs an approved, current server schedule for the
  // exact catalog and channel, including customer tax inside the fixed price.
  const policy=JSON.parse(env.DANA_COMMERCIAL_MARGIN_POLICY??'null');
  const marginInputs=async({sku,paymentMode})=>{
   const entry=policy?.channels?.[paymentMode]?.[sku];
   const now=Date.now();
   if((sku==='topup'?policy?.topupCatalogVersion:policy?.catalogVersion)!==commercialCreditProduct(sku).version||
      !Number.isSafeInteger(policy.validUntilMs)||policy.validUntilMs<now+900000||
      !entry||!Number.isSafeInteger(entry.salesTaxIdr)||entry.salesTaxIdr<0||
      !Number.isSafeInteger(entry.otherVariableCostsIdr)||entry.otherVariableCostsIdr<0){
    throw Error('commercial margin inputs unavailable');
   }
   return {...entry,otherVariableCostsIdr:entry.otherVariableCostsIdr+entry.salesTaxIdr};
  };
  await marginInputs(body);
  const context=await getDanaCommercialContext(env);
  const adapter=createDanaProductionInvoiceAdapter({...context,mode:'commercial-authorized-v1',checkoutOrigin:'https://m.dana.id',mcc:'7372',marginInputs,topupApproved,fetchImpl:globalThis.fetch});
  if(!await stillAuthorized())return respond(401,{error:'authentication_required'});
  const invoice=await adapter.reserve({ownerId:owner,sku:body.sku,paymentMode:body.paymentMode});
  if(invoice.result!=='reserved')return respond(409,{error:'checkout_requires_review'});
  if(!await stillAuthorized())return respond(401,{error:'authentication_required'});
  const checkout=await adapter.dispatch({ownerId:owner,invoiceId:invoice.invoiceId});
  if(!await stillAuthorized())return respond(401,{error:'authentication_required'});
  if(checkout.result!=='checkout_ready')return respond(409,{error:'checkout_requires_review',invoiceId:invoice.invoiceId});

  let payment={checkoutUrl:checkout.artifact};
  if(checkout.paymentMode==='qris'){
   const qr=qrcode(0,'M');
   qr.addData(checkout.artifact,'Byte');
   qr.make();
   payment={qrImage:qr.createDataURL(5,20)};
  }
  return respond(201,{invoiceId:invoice.invoiceId,priceIdr:invoice.amountIdr,currency:'IDR',expiresAtMs:invoice.expiresMs,paymentMode:checkout.paymentMode,...payment});
 }catch{
  return respond(503,{error:'checkout_unavailable'});
 }
}
