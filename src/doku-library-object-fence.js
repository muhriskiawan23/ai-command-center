// A durable coordinator must hold exclusive ownership until the callback finishes.
// No expiring lease or local in-memory mutex is accepted as a production substitute.
export function createLibraryObjectFence({coordinator,enabled=false,attested=false}={}){
 return async function withExclusiveObject(accountId,fileId,operation){
  if(enabled!==true||attested!==true||typeof coordinator?.runExclusive!=='function')throw Error('object fence unavailable');
  if(typeof accountId!=='string'||!/^\d{6,255}$/.test(accountId)||typeof fileId!=='string'||!/^[a-f0-9]{32}$/.test(fileId)||typeof operation!=='function')throw Error('invalid object fence');
  return coordinator.runExclusive('library:'+accountId+':'+fileId,operation);
 };
}
