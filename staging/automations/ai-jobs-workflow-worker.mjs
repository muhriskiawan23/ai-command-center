import { WorkflowEntrypoint } from 'cloudflare:workers';
import worker from './ai-jobs-turso-worker.mjs';
import { runWorkflowPilot } from './ai-jobs-workflow-runner.mjs';
import { runApiWorkflowPilot } from './ai-jobs-api-workflow-runner.mjs';
import { runMultiWorkflowPilot } from './ai-jobs-multi-workflow-runner.mjs';
export class BorAiJobsPilotWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    if (this.env.BOR_AI_JOBS_RUNTIME_MODE === 'multi_user_v1') {
      let p=event.payload; if(typeof p==='string'&&p.length<=512)try{p=JSON.parse(p)}catch{}
      if(p?.pilot==='bor-ai-api-v1')return runApiWorkflowPilot(event,step,this.env);
      return runMultiWorkflowPilot(event,step,this.env);
    }
    return runWorkflowPilot(event, step, this.env);
  }
}
export default worker;
