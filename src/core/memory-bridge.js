// Server-side adapter for existing opt-in memory. The principal must come
// from authenticated session state, not the browser or a model-generated plan.
// No writes, new storage, or authorization of other capabilities.
const empty = Object.freeze({available:false,enabled:false,context:''});
export async function readCoreMemory({principal, readState, renderContext, reauthorize} = {}) {
  if (principal?.kind !== 'user') return empty;
  if (typeof principal.subjectId !== 'string' || !principal.subjectId ||
      typeof readState !== 'function' || typeof renderContext !== 'function' ||
      (reauthorize !== undefined && typeof reauthorize !== 'function'))
    throw new TypeError('invalid_memory_adapter');
  const ownerId=principal.subjectId;
  let state = await readState(ownerId);
  if (state?.available !== true) return empty;
  if (state.enabled !== true) return Object.freeze({available:true,enabled:false,context:''});
  if (!Array.isArray(state.items)) throw new TypeError('invalid_memory_state');
  // Optional trusted runtime fence: avoid rendering a stale opt-in or deleted
  // item if the session/settings changed while reading. This does not make a
  // subsequent provider dispatch atomic with consent.
  if(reauthorize){
    const snapshot=JSON.stringify(state.items);
    if(await reauthorize(ownerId)!==true||principal.kind!=='user'||principal.subjectId!==ownerId)return empty;
    const current=await readState(ownerId);
    if(current?.available!==true)return empty;
    if(current.enabled!==true)return Object.freeze({available:true,enabled:false,context:''});
    if(!Array.isArray(current.items))throw new TypeError('invalid_memory_state');
    if(JSON.stringify(current.items)!==snapshot)return empty;
    if(await reauthorize(ownerId)!==true||principal.kind!=='user'||principal.subjectId!==ownerId)return empty;
    if(current?.available!==true)return empty;
    if(current.enabled!==true)return Object.freeze({available:true,enabled:false,context:''});
    if(!Array.isArray(current.items)||JSON.stringify(current.items)!==snapshot)return empty;
    state=current;
  }
  const context = renderContext(state.items);
  if (typeof context !== 'string') throw new TypeError('invalid_memory_context');
  return Object.freeze({available:true,enabled:true,context});
}
