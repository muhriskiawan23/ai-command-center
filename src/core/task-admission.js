// Offline journal admission invariant. Never authorizes or dispatches an action.
// Check only new starts after replay and revision validation; historical events
// remain readable even if an earlier prototype allowed parallel steps.
export function assertSerialTaskStart(state,event) {
  if(event.type==='start'&&state.steps.some(step=>step.status==='running'))
    throw Error('task_run_in_progress');
}
