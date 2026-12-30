export async function libraryContentIdentity(account,bytes){
 if(typeof account!=='string'||!/^\d{6,255}$/.test(account)||!(bytes instanceof Uint8Array)||bytes.length<1||bytes.length>20000000)throw Error('invalid content identity');
 const hex=buffer=>Array.from(new Uint8Array(buffer),v=>v.toString(16).padStart(2,'0')).join('');
 const digest=hex(await crypto.subtle.digest('SHA-256',bytes));
 const scoped=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('bor-library-v1:'+account+':'+digest)));
 return Object.freeze({digest,fileId:scoped.slice(0,32)});
}
