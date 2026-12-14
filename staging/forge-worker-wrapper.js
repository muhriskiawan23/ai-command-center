import app from './index.js';
import {handleForgeStaging} from './src/core/forge-staging-http.js';
export * from './index.js';
export default {
 ...app,
 async fetch(request,env,context){
  const response=await handleForgeStaging(request,env);
  return response??app.fetch(request,env,context);
 }
};
