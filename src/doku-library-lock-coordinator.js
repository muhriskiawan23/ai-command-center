// Requires a single authoritative database. Ambiguous operations retain the lock.
// Manual recovery requires independent proof that the former writer cannot resume.
export function createLibraryLockCoordinator({db,enabled=false,storageAttested=false,clock=Date.now}={}){
 return {async runExclusive(key,operation){
  if(enabled!==true||storageAttested!==true||!db)throw Error('lock coordinator unavailable');
  if(typeof key!=='string'||!/^library:\d{6,255}:[a-f0-9]{32}$/.test(key)||typeof operation!=='function')throw Error('invalid lock');
  const holder=crypto.randomUUID(),now=clock();
  if(!Number.isSafeInteger(now)||now<0)throw Error('invalid clock');
  const acquired=await db.prepare('INSERT INTO library_operation_lock(lock_key,holder,acquired_at_ms) VALUES(?,?,?) ON CONFLICT(lock_key) DO NOTHING').bind(key,holder,now).run();
  if(acquired.success!==true||acquired.meta?.changes!==1)throw Error('lock unavailable');
  // Deliberately do not release on callback failure: remote writes may be ambiguous.
  const value=await operation();
  const released=await db.prepare('DELETE FROM library_operation_lock WHERE lock_key=? AND holder=?').bind(key,holder).run();
  if(released.success!==true||released.meta?.changes!==1)throw Error('lock release unconfirmed');
  return value;
 }};
}
