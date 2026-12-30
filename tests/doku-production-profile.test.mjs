import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveCompactReleaseEnv} from '../src/core/compact-release-config.js';
import {DOKU_PROFILE_BINDING,resolveDokuProductionProfile} from '../src/doku-production-profile.js';
const search={SEARCH_DAILY_ATTEMPT_LIMIT_EXA:'30',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'12',SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true'};
const env={BOR_FEEDBACK_REPORT_OWNER_ID:'1234567890',EXISTING_SECRET:'secret-fixture',[DOKU_PROFILE_BINDING]:JSON.stringify({version:1,search,checkout:'canary'})};
test('profile restores identical search values, retains unrelated env and limits checkout to owner',()=>{
 const runtime=resolveCompactReleaseEnv(env);
 for(const [key,value] of Object.entries(search))assert.equal(runtime[key],value);
 assert.equal(runtime.EXISTING_SECRET,env.EXISTING_SECRET);
 assert.equal(runtime.BOR_DOKU_PRODUCTION_MODE,'production-v1');
 assert.equal(runtime.BOR_DOKU_PRODUCTION_CANARY_ACCOUNT,env.BOR_FEEDBACK_REPORT_OWNER_ID);
 assert.equal(runtime.BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED,undefined);
});
test('reject malformed, mixed and unknown keys; staging unchanged',()=>{
 for(const e of [{...env,SEARCH_PROVIDER:'tavily'},{...env,BOR_DOKU_PRODUCTION_MODE:'production-v1'},{...env,BOR_FEEDBACK_REPORT_OWNER_ID:'missing'},{...env,[DOKU_PROFILE_BINDING]:JSON.stringify({version:1,search:{...search,SECRET:'not-allowed'},checkout:'canary'})}])assert.throws(()=>resolveDokuProductionProfile(e));
 const untouched={BOR_DOKU_STAGE:'isolated-staging'};assert.equal(resolveDokuProductionProfile(untouched),untouched);
});
