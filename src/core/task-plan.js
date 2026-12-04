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
  for (const step of byId.values())
    if (step.dependsOn.some(id=>!byId.has(id)||id===step.id)) throw new TypeError('invalid_plan_dependency');
  const remaining = new Set(byId.keys());
  const ordered = [];
  const batches = [];
  while (remaining.size) {
    const ready = [...remaining].filter(id=>byId.get(id).dependsOn.every(dep=>!remaining.has(dep))).sort();
    if (!ready.length) throw new TypeError('cyclic_plan');
    for (const id of ready) { remaining.delete(id); ordered.push(byId.get(id)); }
    batches.push(Object.freeze(ready));
  }
  return Object.freeze({version:1,steps:Object.freeze(ordered),dependencyLayers:Object.freeze(batches)});
}
