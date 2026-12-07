// BOR-010: pure dependency-plan validation for BOR Core.
// This does not authorize, schedule, execute, persist or charge for any step.
const CAPABILITIES = new Set(['chat','research','memory','automations','agent','forge','studio']);
const validId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(s);
export function buildTaskPlan(steps, maxSteps = 64) {
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 64 ||
      !Array.isArray(steps) || steps.length < 1 || steps.length > maxSteps)
    throw new TypeError('invalid_plan_size');
  const byId = new Map();
  for (const step of steps) {
    if (!step || !validId(step.id) || !CAPABILITIES.has(step.capability) ||
        !validId(step.action) || !Array.isArray(step.dependsOn) || step.dependsOn.length > maxSteps ||
        !step.dependsOn.every(validId) || new Set(step.dependsOn).size !== step.dependsOn.length ||
        byId.has(step.id)) throw new TypeError('invalid_plan_step');
    byId.set(step.id,Object.freeze({id:step.id,capability:step.capability,action:step.action,
      dependsOn:Object.freeze([...step.dependsOn])}));
  }
  // Process each dependency edge once rather than scanning every remaining
  // step at every layer. Preserve deterministic lexical ordering per layer.
  const indegree=new Map(),dependents=new Map();
  for(const id of byId.keys())dependents.set(id,[]);
  for(const step of byId.values()){
    indegree.set(step.id,step.dependsOn.length);
    for(const dep of step.dependsOn){
      if(dep===step.id||!byId.has(dep))throw new TypeError('invalid_plan_dependency');
      dependents.get(dep).push(step.id);
    }
  }
  const ordered=[],batches=[];
  let ready=[...byId.keys()].filter(id=>indegree.get(id)===0);
  while(ready.length){
    ready.sort();
    const next=[];
    for(const id of ready){
      ordered.push(byId.get(id));
      for(const child of dependents.get(id)){
        const count=indegree.get(child)-1;
        indegree.set(child,count);
        if(count===0)next.push(child);
      }
    }
    batches.push(Object.freeze(ready));
    ready=next;
  }
  if(ordered.length!==byId.size)throw new TypeError('cyclic_plan');
  return Object.freeze({version:1,steps:Object.freeze(ordered),dependencyLayers:Object.freeze(batches)});
}
