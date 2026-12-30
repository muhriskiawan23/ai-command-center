// Internal maintenance only. Proof must establish irreversible termination of the
// former writer and completion of any remote in-flight operation, not merely age.
export function createLibraryLockRecovery({db,verifyQuiescence,enabled=false,storageAttested=false}={}){
 return async function recoverLock({accountId,fileId,holder}={}){
  if(enabled!==true||storageAttested!==true||!db||typeof verifyQuiescence!=='function')throw Error('lock recovery unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId)||typeof fileId!=='string'||!/^[a-f0-9]{32}$/.test(fileId)||typeof holder!=='string'||!/^[a-f0-9-]{36}$/.test(holder))throw Error('invalid recovery identity');
  const key='library:'+accountId+':'+fileId;
  const row=await db.prepare('SELECT holder,acquired_at_ms FROM library_operation_lock WHERE lock_key=?').bind(key).first();
  if(!row||row.holder!==holder)return {status:'not_current'};
  const proof=await verifyQuiescence({key,holder,acquiredAtMs:row.acquired_at_ms});
  if(proof?.key!==key||proof.holder!==holder||proof.writerTerminated!==true||proof.remoteOperationsQuiescent!==true)return {status:'retained'};
  const result=await db.prepare('DELETE FROM library_operation_lock WHERE lock_key=? AND holder=?').bind(key,holder).run();
  if(result.success!==true)throw Error('release unconfirmed');
  return {status:result.meta?.changes===1?'released':'not_current'};
 };
}
