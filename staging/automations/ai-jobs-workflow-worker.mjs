import { WorkflowEntrypoint } from 'cloudflare:workers';
import worker from './ai-jobs-turso-worker.mjs';
import { runWorkflowPilot } from './ai-jobs-workflow-runner.mjs';
export class BorAiJobsPilotWorkflow extends WorkflowEntrypoint {
  async run(event, step) { return runWorkflowPilot(event, step, this.env); }
}
export default worker;
