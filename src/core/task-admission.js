// Offline journal admission invariant. Never authorizes or dispatches an action.
// Check only new starts after replay and revision validation; historical events
// remain readable even if an earlier prototype allowed parallel steps.
export function assertSerialTaskStart(state,event) {
  if(event.type==='start'&&state.steps.some(step=>step.status==='running'))
    throw Error('task_run_in_progress');
}
// The dedicated Automation adapter owns review creation and acknowledgement.
// Generic journal writes must not manufacture or mutate a review, even if a
// reserved action was embedded in an ordinary task. Historical reads are unaffected.
export function hasTaskActionCapabilityMismatch(state) {
  return state.steps.some(step=>!step.action.startsWith(step.capability+'.'));
}
export function assertGenericJournalTask(state) {
  if(state.taskId.startsWith('automation:')||state.steps.some(step=>step.action==='automations.review_due'))
    throw Error('automation_review_adapter_required');
  // Match the scheduler namespace check before any generic journal write.
  // Keep legacy malformed plans readable for investigation, never admissible.
  if(hasTaskActionCapabilityMismatch(state))
    throw Error('task_action_capability_mismatch');
}
