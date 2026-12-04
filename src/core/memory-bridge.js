// Server-side adapter for existing opt-in memory. The principal must come
// from authenticated session state, not the browser or a model-generated plan.
// No writes, new storage, or authorization of other capabilities.
const empty = Object.freeze({available:false,enabled:false,context:''});
export async function readCoreMemory({principal, readState, renderContext} = {}) {
  if (principal?.kind !== 'user') return empty;
  if (typeof principal.subjectId !== 'string' || !principal.subjectId ||
      typeof readState !== 'function' || typeof renderContext !== 'function')
    throw new TypeError('invalid_memory_adapter');
  const state = await readState(principal.subjectId);
  if (state?.available !== true) return empty;
  if (state.enabled !== true) return Object.freeze({available:true,enabled:false,context:''});
  if (!Array.isArray(state.items)) throw new TypeError('invalid_memory_state');
  const context = renderContext(state.items);
  if (typeof context !== 'string') throw new TypeError('invalid_memory_context');
  return Object.freeze({available:true,enabled:true,context});
}
