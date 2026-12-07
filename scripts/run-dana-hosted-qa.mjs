// Operator-only entrypoint. Default is strictly read-only. Never run in CI with secrets.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {makeReadOnlyCloudflare,preflight} from './dana-hosted-qa-preflight.mjs';
import {makeVersionAdapter} from './dana-hosted-qa-version-adapter.mjs';
import {runQaLifecycle,baseline} from './dana-hosted-qa-lifecycle.mjs';

export async function runOperator({args=[],env={},fetcher=fetch,source,readFactory=makeReadOnlyCloudflare,versionFactory=makeVersionAdapter,lifecycle=runQaLifecycle}={}){
  const live=args.length===1&&args[0]==='--execute-sandbox-qa';
  if(args.length!==0&&!live)throw Error('Unsupported arguments');
  if(live&&(env.CI||env.GITHUB_ACTIONS))throw Error('Live QA forbidden in CI');
  if(live&&env.DANA_QA_OWNER_APPROVAL!==baseline.worker+':temporary-traffic-and-rollback')throw Error('Explicit sandbox approval required');
  const accountId=env.DANA_QA_CF_ACCOUNT_ID;
  const read=readFactory({accountId,apiToken:env.DANA_QA_CF_READ_TOKEN,fetcher});
  const state=await preflight({read,fetcher});
  if(!live)return {mode:'read-only',...state};
  if(!state.authorizedQaReady)throw Error('Logging or sandbox preflight HOLD');
  if(typeof env.DANA_QA_CF_WRITE_TOKEN!=='string'||!env.DANA_QA_CF_WRITE_TOKEN||env.DANA_QA_CF_WRITE_TOKEN===env.DANA_QA_CF_READ_TOKEN)throw Error('Separate scoped write credential required');
  const adapter=versionFactory({accountId,apiToken:env.DANA_QA_CF_WRITE_TOKEN,source,authorized:true,fetcher});
  return {mode:'sandbox-qa',...await lifecycle({adapter,authorized:true,fetcher})};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const result=await runOperator({args:process.argv.slice(2),env:process.env,source:readFileSync(new URL('../src/dana-sandbox-worker.js',import.meta.url),'utf8')});
    console.log(JSON.stringify(result));
    if(result.mode==='read-only'&&!result.authorizedQaReady)process.exitCode=2;
  }catch{
    console.error('DANA operator stopped; reconcile active version and secrets before retrying. No credentials or raw errors logged.');
    process.exitCode=1;
  }
}
