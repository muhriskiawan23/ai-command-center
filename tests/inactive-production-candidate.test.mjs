import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
const workflow=readFileSync(new URL('../.github/workflows/bor-ai-deploy.yml',import.meta.url),'utf8');
const slice=(start,end)=>{
 const a=workflow.indexOf(start), b=workflow.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a,'workflow guard anchors');
 return workflow.slice(a,b);
};
const guard=slice('          # Inactive candidate guard:', '          if [[ "$BOR_IMAGES_ENABLED" == "true" ]]; then');
const baseline={BOR_INACTIVE_CANDIDATE_ONLY:'true',TEXT_BUDGET_ACTION:'unchanged',LUNA_OWNER_STREAM_ACTION:'unchanged',EXA_OWNER_SMOKE_ACTION:'unchanged',FREE_FEATURE_QUOTAS:'unchanged',EXA_PUBLIC_ROLLOUT:'unchanged',BOR_IMAGES_ENABLED:'false',IMAGE_PILOT_RELEASE_APPROVED:'false',BOR_BILLING_SHADOW_ENABLED:'false'};
function runGuard(env={},inputs={}){
 const shell=guard.replace(/\$\{\{ inputs\.(\w+) \}\}/g,(_,key)=>inputs[key]??'false');
 return spawnSync('bash',['-c','set -euo pipefail\n'+shell+'\necho passed'],{encoding:'utf8',env:{PATH:process.env.PATH,...baseline,...env}});
}
test('inactive candidate allows only unchanged budget and feature configuration',()=>{
 assert.equal(runGuard().status,0);
 for(const key of ['TEXT_BUDGET_ACTION','LUNA_OWNER_STREAM_ACTION','EXA_OWNER_SMOKE_ACTION','FREE_FEATURE_QUOTAS','EXA_PUBLIC_ROLLOUT']){
  assert.equal(runGuard({[key]:'enable'}).status,1,key);
 }
 for(const key of ['BOR_IMAGES_ENABLED','IMAGE_PILOT_RELEASE_APPROVED','BOR_BILLING_SHADOW_ENABLED']){
  assert.equal(runGuard({[key]:'true'}).status,1,key);
 }
 for(const key of ['apply_db_migrations','allow_reader_shutdown','run_tavily_smoke']){
  assert.equal(runGuard({}, {[key]:'true'}).status,1,key);
 }
 assert.equal(runGuard({BOR_INACTIVE_CANDIDATE_ONLY:'false',TEXT_BUDGET_ACTION:'increase_015'}).status,0);
});
test('inactive candidate denies legacy config, preview URLs and budget drift',()=>{
 const line=workflow.split('\n').find(x=>x.includes('Inactive candidate requires preserved modern bindings'));
 assert.ok(line);
 const evaluate=(overrides={})=>runInNewContext(line,{process:{env:{BOR_INACTIVE_CANDIDATE_ONLY:'true'}},useActiveSnapshot:true,previewsEnabled:false,budgetAction:'unchanged',...overrides});
 assert.doesNotThrow(()=>evaluate());
 for(const v of [{useActiveSnapshot:false},{previewsEnabled:true},{budgetAction:'increase_015'}])assert.throws(()=>evaluate(v),/Inactive candidate requires/);
});
test('inactive branch skips candidate chat and exits before any traffic promotion',()=>{
 const gate=slice('          if [[ "$BOR_INACTIVE_CANDIDATE_ONLY" == "true" ]]; then\n            if [[ "
 const script='set -euo pipefail\nsmoke_chat(){ exit 17; }; smoke_chat_composer(){ exit 17; }; smoke_reader_preservation(){ exit 17; }; smoke_billing_shadow_auth_guard(){ exit 17; };\n'+gate.replace(/\$\{\{[^}]+\}\}/g,'false');
 const exec=env=>spawnSync('bash',['-c',script],{encoding:'utf8',env:{PATH:process.env.PATH,BOR_INACTIVE_CANDIDATE_ONLY:'true',BOR_ACTIVE_SNAPSHOT_PRESERVE:'true',candidate_url:'none',...env}});
 assert.equal(exec().status,0);
 assert.equal(exec({candidate_url:'https://example.test'}).status,1);
 assert.equal(exec({BOR_ACTIVE_SNAPSHOT_PRESERVE:'false'}).status,1);
 const stop=workflow.indexOf('No runtime smoke or promotion performed.');
 const parity=workflow.indexOf('result = assertActiveSnapshotRoutineParity');
 const recheck=workflow.indexOf('Active Worker version remains unchanged since candidate preflight');
 const promote=workflow.indexOf('wrangler versions deploy "$version_id@100"');
 assert.ok(parity<recheck&&recheck<stop&&stop<promote);
 assert.match(workflow.slice(stop,promote),/exit 0/);
 assert.match(workflow,/inactive_candidate_only:\n[\s\S]*?default: false/);
 for(const name of ['Verify production endpoints','Verify image feature deployment state without paid inference']){
  const step=workflow.split('      - name: '+name+'\n')[1];
  assert.ok(step.startsWith('        if: $'+'{{ !inputs.inactive_candidate_only }}'));
 }
});

test('API-origin upload relaxes strict only on an explicitly inactive preserved snapshot',()=>{
 const gate=slice('          # An API-origin Worker triggers Wrangler', '          WRANGLER_OUTPUT_FILE_PATH=').replace(/^ {10}/gm,'');
 const script='set -euo pipefail\nupload_args=()\nnode(){ cat >/dev/null; return "${MOCK_PREFLIGHT_STATUS:-0}"; }\n'+gate+'\nprintf "ARG:%s\\n" "${upload_args[@]}"';
 const env={PATH:process.env.PATH,BOR_INACTIVE_CANDIDATE_ONLY:'true',BOR_ACTIVE_SNAPSHOT_PRESERVE:'true',BOR_UPLOAD_KEEP_VARS_STRICT:'true',BOR_CANDIDATE_PREVIEWS_ENABLED:'false',BOR_DEPLOY_CONFIG:'wrangler.active-preserve.generated.jsonc',TEXT_BUDGET_ACTION:'unchanged'};
 const exec=(overrides={})=>spawnSync('bash',['-c',script],{encoding:'utf8',env:{...env,...overrides}});
 const ok=exec();
 assert.equal(ok.status,0,ok.stderr);
 assert.match(ok.stdout,/ARG:--keep-vars/);
 assert.doesNotMatch(ok.stdout,/ARG:--strict/);
 for(const v of [{BOR_ACTIVE_SNAPSHOT_PRESERVE:'false'},{BOR_UPLOAD_KEEP_VARS_STRICT:'false'},{BOR_CANDIDATE_PREVIEWS_ENABLED:'true'},{BOR_DEPLOY_CONFIG:'wrangler.jsonc'},{TEXT_BUDGET_ACTION:'increase_015'},{MOCK_PREFLIGHT_STATUS:'1'}]){
  assert.notEqual(exec(v).status,0,JSON.stringify(v));
  assert.doesNotMatch(exec(v).stdout,/ARG:--keep-vars/);
 }
 const normal=exec({BOR_INACTIVE_CANDIDATE_ONLY:'false'});
 assert.equal(normal.status,0,normal.stderr);
 assert.match(normal.stdout,/ARG:--strict\nARG:--keep-vars/);
});
+'{BOR_ACTIVE_SNAPSHOT_PRESERVE:-false}" != "true" || "$candidate_url" != "none" ]]; then', '          # A manual Cloudflare change');
 const script='set -euo pipefail\nsmoke_chat(){ exit 17; }; smoke_chat_composer(){ exit 17; }; smoke_reader_preservation(){ exit 17; }; smoke_billing_shadow_auth_guard(){ exit 17; };\n'+gate.replace(/\$\{\{[^}]+\}\}/g,'false');
 const exec=env=>spawnSync('bash',['-c',script],{encoding:'utf8',env:{PATH:process.env.PATH,BOR_INACTIVE_CANDIDATE_ONLY:'true',BOR_ACTIVE_SNAPSHOT_PRESERVE:'true',candidate_url:'none',...env}});
 assert.equal(exec().status,0);
 assert.equal(exec({candidate_url:'https://example.test'}).status,1);
 assert.equal(exec({BOR_ACTIVE_SNAPSHOT_PRESERVE:'false'}).status,1);
 const stop=workflow.indexOf('No runtime smoke or promotion performed.');
 const parity=workflow.indexOf('result = assertActiveSnapshotRoutineParity');
 const recheck=workflow.indexOf('Active Worker version remains unchanged since candidate preflight');
 const promote=workflow.indexOf('wrangler versions deploy "$version_id@100"');
 assert.ok(parity<recheck&&recheck<stop&&stop<promote);
 assert.match(workflow.slice(stop,promote),/exit 0/);
 assert.match(workflow,/inactive_candidate_only:\n[\s\S]*?default: false/);
 for(const name of ['Verify production endpoints','Verify image feature deployment state without paid inference']){
  const step=workflow.split('      - name: '+name+'\n')[1];
  assert.ok(step.startsWith('        if: $'+'{{ !inputs.inactive_candidate_only }}'));
 }
});

test('API-origin upload relaxes strict only on an explicitly inactive preserved snapshot',()=>{
 const gate=slice('          # An API-origin Worker triggers Wrangler', '          WRANGLER_OUTPUT_FILE_PATH=');
 const script='set -euo pipefail\nupload_args=()\nnode(){ cat >/dev/null; return "${MOCK_PREFLIGHT_STATUS:-0}"; }\n'+gate+'\nprintf "ARG:%s\\n" "${upload_args[@]}"';
 const env={PATH:process.env.PATH,BOR_INACTIVE_CANDIDATE_ONLY:'true',BOR_ACTIVE_SNAPSHOT_PRESERVE:'true',BOR_UPLOAD_KEEP_VARS_STRICT:'true',BOR_CANDIDATE_PREVIEWS_ENABLED:'false',BOR_DEPLOY_CONFIG:'wrangler.active-preserve.generated.jsonc',TEXT_BUDGET_ACTION:'unchanged'};
 const exec=(overrides={})=>spawnSync('bash',['-c',script],{encoding:'utf8',env:{...env,...overrides}});
 const ok=exec();
 assert.equal(ok.status,0,ok.stderr);
 assert.match(ok.stdout,/ARG:--keep-vars/);
 assert.doesNotMatch(ok.stdout,/ARG:--strict/);
 for(const v of [{BOR_ACTIVE_SNAPSHOT_PRESERVE:'false'},{BOR_UPLOAD_KEEP_VARS_STRICT:'false'},{BOR_CANDIDATE_PREVIEWS_ENABLED:'true'},{BOR_DEPLOY_CONFIG:'wrangler.jsonc'},{TEXT_BUDGET_ACTION:'increase_015'},{MOCK_PREFLIGHT_STATUS:'1'}]){
  assert.notEqual(exec(v).status,0,JSON.stringify(v));
  assert.doesNotMatch(exec(v).stdout,/ARG:--keep-vars/);
 }
 const normal=exec({BOR_INACTIVE_CANDIDATE_ONLY:'false'});
 assert.equal(normal.status,0,normal.stderr);
 assert.match(normal.stdout,/ARG:--strict\nARG:--keep-vars/);
});
