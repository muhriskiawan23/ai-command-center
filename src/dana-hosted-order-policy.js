// Sandbox Hosted Checkout policy, no provider calls or payment authority.
const storeIdOk=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
export function hostedOrderFields(order,nowMs){
 if(!order||order.provider!=='dana'||order.environment!=='sandbox'||order.mode!=='hosted'||!Number.isSafeInteger(nowMs)||nowMs<0||!Number.isSafeInteger(order.expiresAtMs)||order.expiresAtMs<=nowMs||order.expiresAtMs-nowMs>1800000||Math.floor(order.expiresAtMs/1000)<=Math.floor(nowMs/1000))throw new Error('Invalid DANA hosted sandbox expiry');
 if(order.storeId!==undefined&&!storeIdOk(order.storeId))throw new Error('Invalid DANA hosted store ID');
 return Object.freeze(order.storeId===undefined?{}:{externalStoreId:order.storeId});
}
