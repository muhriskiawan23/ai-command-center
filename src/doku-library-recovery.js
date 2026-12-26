// Recovery requires an external exclusive per-object fence shared by all writers.
// Age alone never proves that an upload has stopped.
export function createLibraryRecovery({db,storage,withExclusiveObject,enabled=false,clock=Date.now}={}){
 return async function recover({olderThanMs=900000,limit=50}={}){
  if(enabled!==true||!db||!storage||typeof withExclusiveObject!=='function')throw Error('recovery unavailable');
  if(!Number.isSafeInteger(olderThanMs)||olderThanMs<900000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('invalid recovery bounds');
  const cutoff=clock()-olderThanMs;
  const result=await db.prepare("SELECT file_id,account_id FROM library_object WHERE state IN ('reserved','deleting') AND created_at_ms<=? ORDER BY created_at_ms,file_id LIMIT ?").bind(cutoff,limit).all();
  if(result.success!==true||!Array.isArray(result.results))throw Error('recovery scan failed');
  const counts={ready:0,removed:0,pending:0,errors:0};
  const run=async(sql,...args)=>{const r=await db.prepare(sql).bind(...args).run();if(r.success!==true||r.meta?.changes!==1)throw Error('state change unconfirmed')};
  for(const item of result.results){
   try{
    const outcome=await withExclusiveObject(item.account_id,item.file_id,async()=>{
     const row=await db.prepare('SELECT * FROM library_object WHERE account_id=? AND file_id=?').bind(item.account_id,item.file_id).first();
     if(!row||row.created_at_ms>cutoff||!['reserved','deleting'].includes(row.state))return 'pending';
     if(row.state==='reserved'){
      const object=await storage.get(row.object_key);
      if(object){
       await object.body?.cancel?.();
       if(object.size!==row.size_bytes)return 'pending';
       await run("UPDATE library_object SET state='ready' WHERE account_id=? AND file_id=? AND state='reserved'",row.account_id,row.file_id);
       return 'ready';
      }
      await run("UPDATE library_object SET state='deleting' WHERE account_id=? AND file_id=? AND state='reserved'",row.account_id,row.file_id);
     }
     await storage.remove(row.object_key);
     await run("DELETE FROM library_object WHERE account_id=? AND file_id=? AND state='deleting'",row.account_id,row.file_id);
     return 'removed';
    });
    counts[['ready','removed','pending'].includes(outcome)?outcome:'pending']++;
   }catch{counts.errors++}
  }
  return counts;
 };
}
