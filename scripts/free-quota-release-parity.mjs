// Read-only release preflight: never emits binding values or secret material.
import { assertRoutineBindingParity } from './routine-release-binding-parity.mjs';
import { FREE_QUOTA_BINDING, FREE_QUOTA_VERSION, FREE_QUOTA_VALUES } from '../src/core/compact-release-config.js';

const counted = new Set(['plain_text','secret_text','json']);
const names = new Set(Object.keys(FREE_QUOTA_VALUES));

export function assertFreeQuotaReleaseParity(active, candidate) {
  const a=active?.resources?.bindings, b=candidate?.resources?.bindings;
  if(!Array.isArray(a)||!Array.isArray(b)) throw new Error('Quota migration metadata unavailable');
  const profile=b.filter(x=>x?.name===FREE_QUOTA_BINDING);
  if(a.some(x=>x?.name===FREE_QUOTA_BINDING)||profile.length!==1||
     profile[0].type!=='plain_text'||profile[0].text!==FREE_QUOTA_VERSION||
     b.some(x=>names.has(x?.name))) throw new Error('Quota migration profile mismatch');
  for(const [name,value] of Object.entries(FREE_QUOTA_VALUES)){
    const rows=a.filter(x=>x?.name===name);
    if(rows.length!==1||rows[0].type!=='plain_text'||rows[0].text!==value)
      throw new Error('Quota migration active values mismatch');
  }
  // Retain existing strict parity for every unrelated binding, including secret names.
  const retained=a.filter(x=>!names.has(x?.name));
  const next=b.filter(x=>x?.name!==FREE_QUOTA_BINDING);
  assertRoutineBindingParity({resources:{bindings:retained}},{resources:{bindings:next}});
  const before=a.filter(x=>counted.has(x.type)).length;
  const after=b.filter(x=>counted.has(x.type)).length;
  if(before>64||after>64||before-after!==names.size-1) throw new Error('Quota migration slot count mismatch');
  return {before,after,freed:before-after,remaining:64-after};
}
