// BOR Core Dispatcher kernel — trusted-port composition boundary.
// This is an orchestration kernel, not an HTTP route or a production adapter.
// Every port must be supplied by trusted server code; there are no permissive defaults.
// A durable implementation must back authorize/claim/settle/finish with atomic storage.
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const ref = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const capabilities = new Set(["chat","research","memory","automations","agent","forge","studio"]);
const required = ["authenticate","authorizeWorkspace","loadTask","authorizeStep","verifyApproval","reserveBudget","persistDispatchIntent","claimDispatch","dispatchOnce","observeOutcome","settleBudget","finishTask","releaseReservation","markUncertain"];
function assertPorts(ports) {
  if (!ports || typeof ports !== "object" || required.some(name => typeof ports[name] !== "function"))
    throw new TypeError("core_dispatch_ports_incomplete");
}
function blocked(reason, extra = {}) { return Object.freeze({status:"blocked",reason,...extra}); }
function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}
const stepStatuses = new Set(["pending","awaiting_approval","running","succeeded","failed","uncertain","cancelled","blocked"]);
function validTaskSteps(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 64) return false;
  const ids = new Set();
  for (const step of steps) {
    if (!step || typeof step !== "object" || Array.isArray(step) || !id(step.id) || ids.has(step.id) ||
        !capabilities.has(step.capability) || typeof step.action !== "string" ||
        !step.action.startsWith(step.capability + ".") || !stepStatuses.has(step.status) ||
        !Object.hasOwn(step,"approvalRef") || !(step.approvalRef === null || id(step.approvalRef)) ||
        !Array.isArray(step.dependsOn) || step.dependsOn.length > 64 ||
        !step.dependsOn.every(id) || new Set(step.dependsOn).size !== step.dependsOn.length ||
        step.dependsOn.includes(step.id)) return false;
    ids.add(step.id);
    if (step.status === "running" && (!id(step.runId) || !id(step.admissionRef))) return false;
    if (["succeeded","failed","uncertain","cancelled"].includes(step.status) && !id(step.receiptRef)) return false;
  }
  return steps.every(step => step.dependsOn.every(dep => ids.has(dep)));
}
// Read-only observations share the Dispatcher authorization boundary, but
// deliberately expose no execution method, provider call, claim or write port.
// Only server-registered read adapters may be selected; HTTP input cannot
// register a handler. Effectful actions continue through the durable path.
function createWorkspaceObserver(ports) {
  if (typeof ports?.authenticate !== "function" ||
      typeof ports?.authorizeWorkspace !== "function" ||
      !ports.observations || Object.getPrototypeOf(ports.observations) !== Object.prototype)
    throw new TypeError("core_observation_ports_incomplete");
  const entries = Object.entries(ports.observations);
  if (!entries.length || entries.length > 64 || entries.some(([action,handler]) =>
    !id(action) || !capabilities.has(action.split(".")[0]) ||
    !/^[a-z]+\.read[A-Z][A-Za-z0-9]*$/.test(action) || (typeof handler !== "function" && !(handler?.scope === "workspace" && typeof handler.read === "function"))))
    throw new TypeError("invalid_core_observation");
  const handlers = new Map(entries.map(([action,handler]) => [action,typeof handler === "function"
    ? {taskScoped:true,read:handler} : {taskScoped:false,read:handler.read}]));
  return Object.freeze({
    async observeWorkspace(request) {
      const handler = handlers.get(request?.action);
      if (!request || !id(request.workspaceId) || !handler ||
          (handler.taskScoped ? !id(request.taskId) : request.taskId != null))
        throw new TypeError("invalid_core_observation_request");
      // Pin only the server-declared action and opaque resource scope.
      const scope = Object.freeze({workspaceId:request.workspaceId,taskId:request.taskId??null,action:request.action});
      const principal = await ports.authenticate();
      if (!principal || principal.kind !== "user" || !id(principal.subjectId))
        return blocked("authentication_required");
      if (await ports.authorizeWorkspace({principal,workspaceId:scope.workspaceId}) !== true)
        return blocked("workspace_forbidden");
      const value = await handler.read({principal,...scope});
      const current = await ports.authenticate();
      if (!current || current.kind !== "user" || current.subjectId !== principal.subjectId)
        return blocked("authentication_required");
      if (await ports.authorizeWorkspace({principal:current,workspaceId:scope.workspaceId}) !== true)
        return blocked("workspace_forbidden");
      const final = await ports.authenticate();
      if (!final || final.kind !== "user" || final.subjectId !== principal.subjectId)
        return blocked("authentication_required");
      return Object.freeze({status:"observed",value});
    },
    // Bounded account-list handoffs are still workspace-scoped. Authorize the
    // entire set before and after reads, with one live bulk storage check at
    // each boundary rather than multiplying session and D1 reads by list size.
    async observeWorkspaces(requests) {
      if (typeof ports.authorizeWorkspaces !== "function" || !Array.isArray(requests) ||
          requests.length < 1 || requests.length > 8)
        throw new TypeError("invalid_core_observation_batch");
      const scopes = Object.freeze(requests.map(request => {
        const handler = handlers.get(request?.action);
        if (!request || !id(request.workspaceId) || !handler ||
            (handler.taskScoped ? !id(request.taskId) : request.taskId != null))
          throw new TypeError("invalid_core_observation_request");
        return Object.freeze({workspaceId:request.workspaceId,taskId:request.taskId??null,action:request.action});
      }));
      const workspaceIds = Object.freeze([...new Set(scopes.map(scope=>scope.workspaceId))]);
      const principal = await ports.authenticate();
      if (!principal || principal.kind !== "user" || !id(principal.subjectId))
        return blocked("authentication_required");
      const authorize = (p,phase) => ports.authorizeWorkspaces({principal:p,workspaceIds,phase});
      if (await authorize(principal,"before") !== true) return blocked("workspace_forbidden");
      const values = [];
      for (const scope of scopes) values.push(await handlers.get(scope.action).read({principal,...scope}));
      const current = await ports.authenticate();
      if (!current || current.kind !== "user" || current.subjectId !== principal.subjectId)
        return blocked("authentication_required");
      if (await authorize(current,"after") !== true) return blocked("workspace_forbidden");
      const final = await ports.authenticate();
      if (!final || final.kind !== "user" || final.subjectId !== principal.subjectId)
        return blocked("authentication_required");
      return Object.freeze({status:"observed",values:Object.freeze(values)});
    }
  });
}
export function createCoreDispatcher({ports, now = () => Date.now(), mode = "durable"} = {}) {
  if (mode === "observation") return createWorkspaceObserver(ports);
  if (mode !== "durable") throw new TypeError("invalid_core_dispatch_mode");
  assertPorts(ports);
  if (typeof now !== "function") throw new TypeError("invalid_dispatch_clock");
  return Object.freeze({
    async dispatch(request) {
      if (!request || typeof request !== "object" || !id(request.requestId) || !id(request.operationKey) ||
          !id(request.workspaceId) || !id(request.taskId) || !id(request.stepId) ||
          !id(request.action) || !Number.isSafeInteger(request.expectedRevision) ||
          request.expectedRevision < 0) throw new TypeError("invalid_dispatch_request");
      const startedAt = now();
      if (!Number.isSafeInteger(startedAt) || startedAt < 0) throw new TypeError("invalid_dispatch_clock");
      const principal = await ports.authenticate(request);
      if (!principal || principal.kind !== "user" || !id(principal.subjectId))
        return blocked("authentication_required");
      if (await ports.authorizeWorkspace({principal,workspaceId:request.workspaceId}) !== true)
        return blocked("workspace_forbidden");
      const task = await ports.loadTask({principal,workspaceId:request.workspaceId,taskId:request.taskId});
      if (!task || task.version !== 1 || task.taskId !== request.taskId ||
          !Number.isSafeInteger(task.revision) || task.revision < 0 || task.revision > 512 ||
          task.revision !== request.expectedRevision || typeof task.stopping !== "boolean" ||
          !["pending","running","stopping","awaiting_approval","succeeded","failed","reconciliation_required","cancelled"].includes(task.status) ||
          !validTaskSteps(task.steps))
        return blocked("task_revision_conflict");
      if (task.stopping === true || ["succeeded","failed","reconciliation_required","cancelled"].includes(task.status))
        return blocked("task_stopped");
      const step = task.steps.find(item => item?.id === request.stepId);
      if (!step || step.action !== request.action || !capabilities.has(step.capability) ||
          !step.action.startsWith(step.capability + ".") || !Array.isArray(step.dependsOn) ||
          step.dependsOn.length > 64 || !step.dependsOn.every(id) ||
          new Set(step.dependsOn).size !== step.dependsOn.length ||
          !Object.hasOwn(step,"approvalRef") || !(step.approvalRef === null || id(step.approvalRef)) ||
          step.status !== "pending")
        return blocked("step_not_dispatchable");
      if (task.steps.some(item => item?.status === "running")) return blocked("task_run_in_progress");
      if (step.dependsOn.some(dep => !task.steps.some(item => item?.id === dep && item?.status === "succeeded")))
        return blocked("dependency_not_satisfied");
      const admission = await ports.authorizeStep({principal,workspaceId:request.workspaceId,task,step,at:startedAt});
      if (!admission || admission.allowed !== true || !ref(admission.admissionRef) ||
          typeof admission.requiresApproval !== "boolean" ||
          !Number.isSafeInteger(admission.maxCostMicroUsd) || admission.maxCostMicroUsd < 0)
        return blocked("step_admission_denied");
      const approvalRequired = admission.requiresApproval === true || step.capability === "forge" || step.approvalRef !== null;
      let approval = null;
      if (approvalRequired) {
        // Approval must already be observed in the durable task journal. A successful
        // live check cannot substitute for the journaled approval-observed transition.
        if (step.approvalRef === null) return blocked("approval_required");
        approval = await ports.verifyApproval({principal,workspaceId:request.workspaceId,task,step,admission,expectedApprovalRef:step.approvalRef});
        if (!approval || approval.verified !== true || !ref(approval.approvalRef) ||
            (step.approvalRef !== null && approval.approvalRef !== step.approvalRef))
          return blocked("approval_required");
        // Preserve the verified approval evidence through every durable boundary.
        // Adapters must bind its immutable reference/digest into reservation, intent and claim.
        approval = deepFreeze({...approval});
      }
      // requestId is correlation metadata only. operationKey must be generated by
      // trusted server code (normally the Worker route), never copied from client JSON.
      // Durable adapters bind it to the complete immutable operation digest and reject
      // same-key/different-digest reuse. This kernel cannot establish that trust itself.
      const operationKey = request.operationKey;
      let reservation;
      try {
        reservation = await ports.reserveBudget({principal,workspaceId:request.workspaceId,task,step,admission,approval,operationKey});
      } catch {
        // The hold may have committed even if its acknowledgement was lost.
        await ports.markUncertain({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation:null,reason:"budget_reservation_outcome_ambiguous",settled:false,operationKey});
        return blocked("reconciliation_required");
      }
      if (reservation?.reserved === false) return blocked("budget_reservation_denied");
      if (!reservation || reservation.reserved !== true || !ref(reservation.reservationRef) ||
          !Number.isSafeInteger(reservation.reservedMicroUsd) || reservation.reservedMicroUsd < 0 ||
          reservation.reservedMicroUsd > admission.maxCostMicroUsd) {
        await ports.markUncertain({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation:reservation?.reservationRef?reservation:null,reason:"budget_reservation_outcome_ambiguous",settled:false,operationKey});
        return blocked("reconciliation_required");
      }
      let dispatchBoundaryAttempted = false;
      let claimed = false;
      let settled = false;
      try {
        // Intent persistence is itself a durable boundary. A lost acknowledgement
        // may hide a committed intent that another worker could later claim.
        // Fence and reconcile; do not release the hold on an ambiguous write.
        dispatchBoundaryAttempted = true;
        const intent = await ports.persistDispatchIntent({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,operationKey});
        if (!intent || intent.persisted !== true || !ref(intent.intentRef))
          throw new Error("dispatch_intent_not_persisted");
        // From this point, a transport error can hide a committed claim. Do not release
        // funds or issue another provider call unless the durable adapter proves no claim.
        const claim = await ports.claimDispatch({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,intent,operationKey});
        if (claim && claim.claimed === false) {
          await ports.releaseReservation({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,reason:"dispatch_not_claimed",operationKey});
          return blocked("dispatch_already_claimed",{reservationRef:reservation.reservationRef});
        }
        if (!claim || claim.claimed !== true || !ref(claim.claimRef))
          throw new Error("dispatch_claim_unconfirmed");
        claimed = true;
        // This is the only provider/runner invocation in this request. Never retry here.
        const dispatched = await ports.dispatchOnce({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,intent,claim,operationKey});
        if (!dispatched || dispatched.accepted !== true || !ref(dispatched.executionRef))
          throw new Error("dispatch_acceptance_unconfirmed");
        const observed = await ports.observeOutcome({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,claim,operationKey,executionRef:dispatched.executionRef});
        if (!observed || observed.authoritative !== true || !ref(observed.receiptRef) ||
            !["succeeded","failed","cancelled"].includes(observed.outcome) ||
            !Number.isSafeInteger(observed.actualCostMicroUsd) || observed.actualCostMicroUsd < 0 ||
            observed.actualCostMicroUsd > reservation.reservedMicroUsd ||
            observed.actualCostMicroUsd > admission.maxCostMicroUsd)
          throw new Error("authoritative_outcome_unavailable_or_over_budget");
        const settlement = await ports.settleBudget({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,claim,executionRef:dispatched.executionRef,observed,operationKey});
        // A positive acknowledgement can still be malformed or cross-bound to the
        // wrong receipt. Preserve that the debit may have committed for reconciliation.
        settled = settlement?.settled === true;
        if (!settlement || settlement.settled !== true || !ref(settlement.settlementRef) ||
            settlement.receiptRef !== observed.receiptRef)
          throw new Error("budget_settlement_unconfirmed");
        const finished = await ports.finishTask({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,claim,executionRef:dispatched.executionRef,observed,settlement,operationKey});
        if (!finished || finished.finished !== true || finished.receiptRef !== observed.receiptRef ||
            finished.settlementRef !== settlement.settlementRef)
          throw new Error("task_finish_unconfirmed");
        return Object.freeze({status:"completed",executionRef:dispatched.executionRef,receiptRef:finished.receiptRef,settlementRef:settlement.settlementRef});
      } catch (error) {
        if (dispatchBoundaryAttempted || claimed) {
          // Intent or claim may have committed even when its acknowledgement was lost.
          // Preserve the hold and reconcile; never release or dispatch on ambiguity.
          await ports.markUncertain({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,reason:"dispatch_boundary_outcome_ambiguous",settled,operationKey});
          return blocked("reconciliation_required",{reservationRef:reservation.reservationRef});
        }
        await ports.releaseReservation({principal,workspaceId:request.workspaceId,task,step,admission,approval,reservation,reason:"dispatch_not_claimed",operationKey});
        return blocked("dispatch_not_started");
      }
    }
  });
}
