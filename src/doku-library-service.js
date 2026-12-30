import {libraryContentIdentity} from './doku-library-content-id.js';
// Candidate service. Trusted account identity and quota provisioning are prerequisites.
export function createLibraryService({db,storage,withExclusiveObject,enabled=false,clock=Date.now}={}){
 const guard=account=>{if(enabled!==true||!db||!storage||typeof withExclusiveObject!=='function')throw Error('library disabled');if(typeof account!=='string'||!/^\d{6,255}$/.test(account))throw Error('invalid owner');};
 const hex=()=>crypto.randomUUID().replaceAll('-','');
 const read=(account,id)=>db.prepare('SELECT * FROM library_object WHERE account_id=? AND file_id=?').bind(account,id).first();
 const run=async(sql,...args)=>{const r=await db.prepare(sql).bind(...args).run();if(r.success!==true||r.meta?.changes!==1)throw Error('library state change unconfirmed');};
 return {
  async upload(account,name,bytes){
   guard(account);
   if(typeof name!=='string'||name.length<1||name.length>255||/[\x00-\x1f\x7f]/.test(name)||!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>20000000)throw Error('invalid upload');
   const {fileId:id}=await libraryContentIdentity(account,bytes),key='library/'+hex()+'/'+id;
   return withExclusiveObject(account,id,async()=>{
   const existing=await read(account,id);
   if(existing){
    if(existing.state!=='ready'||existing.size_bytes!==bytes.byteLength)throw Error('content pending reconciliation');
    return {fileId:id,displayName:existing.display_name,sizeBytes:existing.size_bytes};
   }
   await run("INSERT INTO library_object(file_id,account_id,object_key,display_name,size_bytes,created_at_ms,state) VALUES(?,?,?,?,?,?,'reserved')",id,account,key,name,bytes.byteLength,clock());
   // On ambiguous storage/DB failure retain reservation for reconciliation.
   await storage.put(key,bytes,bytes.byteLength);
   await run("UPDATE library_object SET state='ready' WHERE account_id=? AND file_id=? AND state='reserved'",account,id);
   return {fileId:id,displayName:name,sizeBytes:bytes.byteLength};
   });
  },
  async download(account,id){
   guard(account);const row=await read(account,id);
   if(!row||row.state!=='ready')return null;
   const object=await storage.get(row.object_key);
   if(!object||object.size!==row.size_bytes)throw Error('object unavailable');
   return {body:object.body,sizeBytes:row.size_bytes,displayName:row.display_name};
  },
  async remove(account,id){
   guard(account);return withExclusiveObject(account,id,async()=>{
   const row=await read(account,id);
   if(!row)return false;
   // Reserved objects may still have an in-flight writer; recovery must fence it first.
   if(row.state==='reserved')throw Error('upload pending reconciliation');
   if(row.state==='ready')await run("UPDATE library_object SET state='deleting' WHERE account_id=? AND file_id=? AND state='ready'",account,id);
   await storage.remove(row.object_key);
   await run("DELETE FROM library_object WHERE account_id=? AND file_id=? AND state='deleting'",account,id);
   return true;
   });
  }
 };
}
