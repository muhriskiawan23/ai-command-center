// Routine releases must preserve every binding from the active version.
// Secret values are not returned or compared; only secret names and types are attested.
// Do not log metadata or binding values, including plain-text configuration.
export function assertRoutineBindingParity(active,candidate) {
  const index=(version)=>{
    const list=version?.resources?.bindings;
    if(!Array.isArray(list)||list.length===0)throw new Error("Binding metadata unavailable");
    const map=new Map();
    for(const b of list){
      if(typeof b?.name!=="string"||!b.name||typeof b.type!=="string"||!b.type||map.has(b.name))
        throw new Error("Invalid or duplicate binding metadata");
      if(b.type==="plain_text"&&typeof b.text!=="string")throw new Error("Plain-text binding metadata unavailable");
      map.set(b.name,b);
    }
    return map;
  };
  const canonical=value=>{
    if(Array.isArray(value))return value.map(canonical);
    if(value!==null&&typeof value==="object")
      return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
    return value;
  };
  const comparable=b=>{
    if(b.type==="secret_text")return JSON.stringify([b.name,b.type]);
    return JSON.stringify(canonical(b));
  };
  const a=index(active),b=index(candidate);
  const missing=[...a.keys()].filter(n=>!b.has(n));
  const added=[...b.keys()].filter(n=>!a.has(n));
  // One narrowly scoped additive security control is allowed in a routine release.
  // It forces production quota and rate-limit bindings to be mandatory; no other
  // new binding or any value drift is accepted by this parity contract.
  const unexpectedAdded=added.filter(name=>!(name==="BOR_REQUIRE_USAGE_BINDINGS"&&b.get(name)?.type==="plain_text"&&b.get(name)?.text==="true"));
  const changed=[...a.keys()].filter(n=>b.has(n)&&comparable(a.get(n))!==comparable(b.get(n)));
  if(missing.length||unexpectedAdded.length||changed.length)
    throw new Error(`Routine release binding parity failed (missing: ${missing.length}; added: ${added.length}; changed: ${changed.length})`);
  return {bindingCount:a.size};
}
