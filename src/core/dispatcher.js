// BOR Core Dispatcher kernel — trusted-port composition boundary.
// This is an orchestration kernel, not an HTTP route or a production adapter.
// Every port must be supplied by trusted server code; there are no permissive defaults.
// A durable implementation must back authorize/claim/settle/finish with atomic storage.
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const ref = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const required = ["authenticate","authorizeWorkspace","loadTask","authorizeStep","verifyApproval","reserveBudget","persistDispatchIntent","claimDispatch","dispatchOnce","observeOutcome","settleBudget","finishTask","releaseReservation","markUncertain"];
function assertPorts(ports) {
  if (!ports || typeof ports !== "object" || required.some(name => typeof ports[name] !== "function"))
    throw new TypeError("core_dispatch_ports_incomplete");
}
function blocked(reason, extra = {}) { return Object.freeze({status:"blocked",reason,...extra}); }
export function createCoreDispatcher({ports, now = () => Date.now()} = {}) {
  assertPorts(ports);
  if (typeof now !== "function") throw new TypeError("invalid_dispatch_clock");
  return Object.freeze({
    async dispatch(request) {
      if (!request || typeof request !== "object" || !id(request.requestId) ||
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
      if (!task || task.taskId !== request.taskId || task.revision !== request.expectedRevision ||
          !Array.isArray(task.steps)) return blocked("task_revision_conflict");
      const step = task.steps.find(item => item?.id === request.stepId);
      if (!step || step.action !== request.action || !id(step.capability) ||
          !step.action.startsWith(step.capability + ".") || !Array.isArray(step.dependsOn) ||
          !["pending","awaiting_approval"].includes(step.status))
        return blocked("step_not_dispatchable");
      if (task.steps.some(item => item.status === "running")) return blocked("task_run_in_progress");
      if (step.dependsOn.some(dep => !task.steps.some(item => item.id === dep && item.status === "succeeded")))
        return blocked("dependency_not_satisfied");
      const admission = await ports.authorizeStep({principal,workspaceId:request.workspaceId,task,step,at:startedAt});
      if (!admission || admission.allowed !== true || !ref(admission.admissionRef) ||
          !Number.isSafeInteger(admission.maxCostMicroUsd) || admission.maxCostMicroUsd < 0)
        return blocked("step_admission_denied");
      if (admission.requiresApproval === true) {
        const approval = await ports.verifyApproval({principal,workspaceId:request.workspaceId,task,step,admission});
        if (!approval || approval.verified !== true || !ref(approval.approvalRef))
          return blocked("approval_required");
      }
      const reservation = await ports.reserveBudget({principal,workspaceId:request.workspaceId,task,step,admission});
      if (!reservation || reservation.reserved !== true || !ref(reservation.reservationRef))
        return blocked("budget_reservation_denied");
      let claimed = false;
      let settled = false;
      try {
        const intent = await ports.persistDispatchIntent({principal,workspaceId:request.workspaceId,task,step,admission,reservation});
        if (!intent || intent.persisted !== true || !ref(intent.intentRef))
          throw new Error("dispatch_intent_not_persisted");
        const claim = await ports.claimDispatch({principal,workspaceId:request.workspaceId,task,step,admission,reservation,intent});
        if (!claim || claim.claimed !== true || !ref(claim.claimRef)) {
          await ports.releaseReservation({principal,workspaceId:request.workspaceId,task,step,reservation,reason:"dispatch_not_claimed"});
          return blocked("dispatch_already_claimed",{reservationRef:reservation.reservationRef});
        }
        claimed = true;
        // This is the only provider/runner invocation in this request. Never retry here.
        const dispatched = await ports.dispatchOnce({principal,workspaceId:request.workspaceId,task,step,admission,reservation,intent,claim});
        if (!dispatched || dispatched.accepted !== true || !ref(dispatched.executionRef))
          throw new Error("dispatch_acceptance_unconfirmed");
        const observed = await ports.observeOutcome({principal,workspaceId:request.workspaceId,task,step,executionRef:dispatched.executionRef});
        if (!observed || observed.authoritative !== true || !ref(observed.receiptRef) ||
            !Number.isSafeInteger(observed.actualCostMicroUsd) || observed.actualCostMicroUsd < 0)
          throw new Error("authoritative_outcome_unavailable");
        const settlement = await ports.settleBudget({principal,workspaceId:request.workspaceId,task,step,reservation,observed});
        if (!settlement || settlement.settled !== true || !ref(settlement.settlementRef))
          throw new Error("budget_settlement_unconfirmed");
        settled = true;
        const finished = await ports.finishTask({principal,workspaceId:request.workspaceId,task,step,observed,settlement});
        if (!finished || finished.finished !== true || !ref(finished.receiptRef))
          throw new Error("task_finish_unconfirmed");
        return Object.freeze({status:"completed",executionRef:dispatched.executionRef,receiptRef:finished.receiptRef,settlementRef:settlement.settlementRef});
      } catch (error) {
        if (claimed) {
          // A post-claim failure is ambiguous. Record for reconciliation; never dispatch again.
          await ports.markUncertain({principal,workspaceId:request.workspaceId,task,step,reservation,reason:"post_claim_outcome_ambiguous",settled});
          return blocked("reconciliation_required",{reservationRef:reservation.reservationRef});
        }
        await ports.releaseReservation({principal,workspaceId:request.workspaceId,task,step,reservation,reason:"dispatch_not_claimed"});
        return blocked("dispatch_not_started");
      }
    }
  });
}
