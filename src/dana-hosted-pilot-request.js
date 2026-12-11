// Offline pilot request preparation. No fetch, dispatch, payment or entitlement authority.
const path='/payment-gateway/v1.0/debit/payment-host-to-host.htm';
const origin='https://app.getborai.com';
const alg={name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
const enc=new TextEncoder();
const id=(v,n)=>typeof v==='string'&&v.length>=1&&v.length<=n&&/^[A-Za-z0-9._-]+$/.test(v);
const check=v=>{if(!v)throw Error('Invalid DANA pilot request');};
const iso=ms=>new Date(ms+25200000).toISOString().slice(0,19)+'+07:00';
// Reservation and config must be trusted server records, never request-body input.
export async function prepareHostedPilotRequest({reservation:r,config:c,key,externalId,nowMs}={}){
 check(c?.mode==='isolated-review'&&c.environment==='production'&&c.paymentMode==='hosted'&&c.qrisEnabled===false&&c.mccConfirmed===true);
 check(id(c.merchantId,64)&&id(c.clientId,36)&&c.channelId==='95221'&&/^\d{4}$/.test(c.mcc));
 check(r?.purpose==='pilot_only'&&r.mode==='hosted'&&r.merchantId===c.merchantId&&id(r.ownerId,64)&&id(r.approvalId,64)&&id(r.attemptId,64));
 check(Number.isSafeInteger(r.amountIdr)&&r.amountIdr>=1&&r.amountIdr<=50000&&id(externalId,36));
 check(Number.isSafeInteger(r.reservedMs)&&r.reservedMs>=0&&Number.isSafeInteger(nowMs)&&nowMs>=r.reservedMs&&nowMs<r.reservedMs+900000&&nowMs<253402275600000-900000);
 check(key?.type==='private'&&key.algorithm?.name===alg.name&&key.algorithm?.hash?.name==='SHA-256'&&key.algorithm?.modulusLength===2048);
 const body=JSON.stringify({partnerReferenceNo:r.attemptId,merchantId:c.merchantId,amount:{value:String(r.amountIdr)+'.00',currency:'IDR'},validUpTo:iso(r.reservedMs+900000),urlParams:[{url:origin+'/checkout/return',type:'PAY_RETURN',isDeeplink:'N'},{url:origin+'/v1.0/debit/notify',type:'NOTIFICATION',isDeeplink:'N'}],additionalInfo:{order:{orderTitle:'BOR AI production pilot',scenario:'REDIRECT'},mcc:c.mcc,envInfo:{sourcePlatform:'IPG',terminalType:'SYSTEM',orderTerminalType:'WEB'}}});
 const timestamp=iso(nowMs),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(body))),v=>v.toString(16).padStart(2,'0')).join('');
 const signature=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign(alg,key,enc.encode('POST:'+path+':'+hash+':'+timestamp)))));
 return Object.freeze({path,method:'POST',body,headers:Object.freeze({'Content-Type':'application/json','X-TIMESTAMP':timestamp,'X-SIGNATURE':signature,'X-PARTNER-ID':c.clientId,'X-EXTERNAL-ID':externalId,'CHANNEL-ID':c.channelId,'ORIGIN':origin}),authorization:'not_granted',networkEnabled:false,commercialEntitlement:false});
}
