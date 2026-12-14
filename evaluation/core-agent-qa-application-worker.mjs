// Isolated QA application entrypoint. Never configure this as production main.
// The Agent pilot's Node-compatible evaluation imports stay outside the
// production Worker dependency graph; all other paths use the actual app.
// No AI, provider or production bindings are installed by this module.
import worker from '../src/index.js';
import {AGENT_QA_PATH,handleCoreAgentQa} from './core-agent-qa-route.js';
export default Object.freeze({
 async fetch(request,env){
  if(new URL(request.url).pathname===AGENT_QA_PATH)return handleCoreAgentQa(request,env);
  return worker.fetch(request,env);
 }
});
