// Non-SNAP request signing; no network calls or fulfillment.
const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
function field(value) {
 if(typeof value!=='string'||!value||/[\r\n]/.test(value)) throw new TypeError('invalid signature component');
 return value;
}
async function components({clientId,requestId,timestamp,target,method,body}) {
 if(!['GET','POST'].includes(method)||!field(target).startsWith('/')) throw new TypeError('invalid request');
 const lines=['Client-Id:'+field(clientId),'Request-Id:'+field(requestId),'Request-Timestamp:'+field(timestamp),'Request-Target:'+target];
 if(method==='POST'){
  if(!(body instanceof Uint8Array)) throw new TypeError('raw body bytes required');
  lines.push('Digest:'+b64(await crypto.subtle.digest('SHA-256',body)));
 } else if(body!==undefined) throw new TypeError('unexpected GET body');
 return enc.encode(lines.join('\n'));
}
async function key(secret,usage){
 if(typeof secret!=='string'||!secret.trim()) throw new TypeError('missing secret');
 return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,[usage]);
}
export async function signDokuRequest(input,secret){
 return 'HMACSHA256='+b64(await crypto.subtle.sign('HMAC',await key(secret,'sign'),await components(input)));
}
export async function verifyDokuNotification({headers,body,target,expectedClientId},secret){
 try{
  if(!expectedClientId||headers.get('Client-Id')!==expectedClientId) return false;
  const signature=headers.get('Signature');
  if(!signature||!/^HMACSHA256=[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  const bytes=Uint8Array.from(atob(signature.slice(11)),c=>c.charCodeAt(0));
  const input={clientId:expectedClientId,requestId:headers.get('Request-Id'),timestamp:headers.get('Request-Timestamp'),target,method:'POST',body};
  return await crypto.subtle.verify('HMAC',await key(secret,'verify'),bytes,await components(input));
 }catch{return false;}
}
// Replay protection, independent status verification and atomic settlement are separate mandatory gates.
