// Trusted server adapter only. No public URLs, browser-selected keys or credentials.
export function createLibraryStorage({bucket,enabled=false,storageAttested=false}={}){
 const check=key=>{
  if(enabled!==true||storageAttested!==true||!bucket)throw Error('library storage unavailable');
  if(typeof key!=='string'||!/^library\/[a-f0-9]{32}\/[a-f0-9]{32}$/.test(key))throw Error('invalid object key');
 };
 return {
  async put(key,bytes,expectedBytes){
   check(key);
   if(!(bytes instanceof Uint8Array)||!Number.isSafeInteger(expectedBytes)||expectedBytes<1||bytes.byteLength!==expectedBytes)throw Error('invalid upload size');
   const result=await bucket.put(key,bytes,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/octet-stream'}});
   if(!result||result.size!==expectedBytes)throw Error('object write unconfirmed');
   return {sizeBytes:result.size};
  },
  async get(key){check(key);return await bucket.get(key);},
  async remove(key){
   check(key);await bucket.delete(key);
   if(await bucket.head(key)!==null)throw Error('object deletion unconfirmed');
   return true;
  }
 };
}
