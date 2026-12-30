import { scheduleAiJobs } from './ai-job-runtime.js';

// Private isolated candidate. No HTTP API, no production routing or queue.
export default {
  fetch() { return new Response('Not found', { status: 404 }); },
  scheduled(event, env, ctx) { scheduleAiJobs(event, env, ctx); }
};
