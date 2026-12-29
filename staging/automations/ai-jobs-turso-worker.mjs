import {createAiJobsTursoDB,AI_JOBS_TURSO_URL} from './ai-jobs-turso-adapter.mjs';
import {scheduleAiJobs,PILOT_CRON} from '../../src/automations/ai-job-runtime.js';

// Never bind a D1 database or use production account/workspace credentials here.
export function makeTursoPilotWorker({dbFactory=createAiJobsTursoDB}={}){
  return {
    fetch(){return new Response('Not found',{status:404});},
    scheduled(event,env,ctx){
      if(event?.cron!==PILOT_CRON || env.BOR_AI_JOBS_ENABLED!=='true' ||
        env.BOR_AI_JOBS_RUNTIME_MODE!=='isolated_pilot_v1' ||
        env.BOR_AI_JOBS_STORAGE!=='isolated_turso_v1' || env.DB ||
        env.BOR_CORE_RELEASE_CONFIG || env.BOR_AI_JOBS_TURSO_URL!==AI_JOBS_TURSO_URL ||
        typeof event.noRetry!=='function') return;
      const DB=dbFactory({url:env.BOR_AI_JOBS_TURSO_URL,token:env.BOR_AI_JOBS_TURSO_TOKEN});
      scheduleAiJobs(event,{...env,DB},ctx);
    }
  };
}
export default makeTursoPilotWorker();
