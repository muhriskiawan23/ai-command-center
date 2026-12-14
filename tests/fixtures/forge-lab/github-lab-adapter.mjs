import { createHash } from 'node:crypto';

const REPOSITORY = 'muhriskiawan23/bor-ai-coding-lab';
const ID = '1481415876';
const API = 'https://api.github.com/repos/' + REPOSITORY;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const USER_BRANCH = /^forge\/review-[a-f0-9]{12}$/;
const ALLOWED = ['examples/greeting-review/greet.mjs', 'examples/greeting-review/greet.test.mjs'];

export function digestReviewedFiles(files) {
  if (!Array.isArray(files) || files.length !== ALLOWED.length) throw new Error('invalid_files');
  const sorted = [...files].sort((a,b)=>a.path.localeCompare(b.path));
  if (sorted.some((f,i)=>f.path !== ALLOWED[i] || typeof f.content !== 'string' || Buffer.byteLength(f.content)>8192)) {
    throw new Error('invalid_files');
  }
  const pairs = sorted.map(f=>[f.path,f.content]);
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

// Requires an already approved, repo-scoped GitHub App token and trusted reviewed-file store.
// Call only on the server; this module is deliberately not a browser route.
export function makeGitHubLabAdapter({ getToken, loadReviewedFiles, authorizeRequest, fetcher = fetch }) {
  if (typeof getToken !== 'function' || typeof loadReviewedFiles !== 'function') throw new Error('adapter_not_configured');
  const checkRepo = repo => { if (repo !== REPOSITORY) throw new Error('repo_not_allowed'); };
  const checkRef = branch => { if (!USER_BRANCH.test(branch)) throw new Error('branch_not_allowed'); };
  const call = async (method, target, body) => {
    // Server-owned authorization bound to the admitted run and exact session.
    // Check again after credential retrieval; never forward a late credential.
    const scope = Object.freeze({repository:REPOSITORY,method,target});
    const active = async () => typeof authorizeRequest === 'function' && await authorizeRequest(scope) === true;
    if (!await active()) throw new Error('github_not_authorized');
    const token = await getToken();
    if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) throw new Error('github_not_authorized');
    if (!await active()) throw new Error('github_not_authorized');
    const destination = target === '/graphql' ? 'https://api.github.com/graphql' : API + target;
    const r = await fetcher(destination, {
      method, redirect:'error', signal:AbortSignal.timeout(10000), headers:{
        Authorization:'Bearer '+token, Accept:'application/vnd.github+json',
        'X-GitHub-Api-Version':'2022-11-28', 'Content-Type':'application/json',
      }, ...(body === undefined ? {} : { body:JSON.stringify(body) }),
    });
    // No retry. In particular, a mutation may have completed even on timeout.
    if (!r.ok) {
      const error = new Error('github_rejected');
      error.status = r.status;
      error.operation = target === '/graphql' ? 'commit_on_branch' : target.startsWith('/git/ref/heads/') ? 'read_ref' : target.startsWith('/git/commits/') ? 'read_commit' :
        target === '/git/trees' ? 'create_tree' : target === '/git/commits' ? 'create_commit' :
        target.startsWith('/git/refs/heads/') ? 'update_ref' : target === '/git/refs' ? 'create_ref' :
        target === '/pulls' ? 'create_draft' : 'read_repo';
      throw error;
    }
    const data = await r.json();
    if (!await active()) throw new Error('github_not_authorized');
    return data;
  };
  const refPath = branch => '/git/ref/heads/' + branch;
  return {
    async readRepository(repository) {
      checkRepo(repository);
      const repo = await call('GET','');
      if (String(repo.id)!==ID || repo.full_name!==REPOSITORY || repo.private!==true || repo.default_branch!=='main') {
        throw new Error('repo_verification_failed');
      }
      const head = await call('GET',refPath('main'));
      if (head.ref!=='refs/heads/main' || !SHA.test(head.object?.sha??'')) throw new Error('head_verification_failed');
      return {id:ID,name:REPOSITORY,private:true,defaultBranch:'main',headSha:head.object.sha};
    },
    async createBranch({repository,branch,baseSha}) {
      checkRepo(repository); checkRef(branch);
      if (!SHA.test(baseSha)) throw new Error('invalid_base');
      const proof = await this.readRepository(repository);
      if (proof.headSha!==baseSha) throw new Error('base_changed');
      const newRef='refs/heads/'+branch;
      const r=await call('POST','/git/refs',{ref:newRef,sha:baseSha});
      return r.ref===newRef && r.object?.sha===baseSha;
    },
    async writeReviewedCommit({repository,branch,expectedHead,runId,patchDigest}) {
      checkRepo(repository); checkRef(branch);
      if (!SHA.test(expectedHead) || !DIGEST.test(patchDigest)) throw new Error('invalid_review');
      if (branch !== 'forge/review-' + patchDigest.slice(0,12)) throw new Error('branch_digest_mismatch');
      const loaded = await loadReviewedFiles(runId);
      const files = Array.isArray(loaded) ? loaded.map(f=>Object.freeze({path:f?.path,content:f?.content})) : loaded;
      if (digestReviewedFiles(files)!==patchDigest) throw new Error('review_digest_mismatch');
      const changes=files.map(f=>({path:f.path,contents:Buffer.from(f.content,'utf8').toString('base64')}));
      // GitHub enforces expectedHeadOid and updates the review ref atomically.
      const data=await call('POST','/graphql',{
        query:'mutation ForgeCommit($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid parents(first: 2) { nodes { oid } } } ref { name prefix target { oid } } } }',
        variables:{input:{
          branch:{repositoryNameWithOwner:REPOSITORY,refName:'refs/heads/'+branch},
          expectedHeadOid:expectedHead,message:{headline:'Apply reviewed Forge example'},fileChanges:{additions:changes},
        }},
      });
      if (data.errors?.length) throw new Error('graphql_commit_rejected');
      const result=data.data?.createCommitOnBranch, commit=result?.commit, ref=result?.ref;
      if (!SHA.test(commit?.oid??'') || commit.oid===expectedHead || commit.parents?.nodes?.length!==1 ||
          commit.parents.nodes[0]?.oid!==expectedHead || ref?.prefix!=='refs/heads/' ||
          ref?.name!==branch || ref.target?.oid!==commit.oid) throw new Error('unverified_update');
      return {sha:commit.oid,parentSha:expectedHead,patchDigest};
    },
    async openDraft({repository,base,branch,expectedHead}) {
      checkRepo(repository); checkRef(branch);
      if (base!=='main' || !SHA.test(expectedHead)) throw new Error('invalid_draft');
      const head=await call('GET',refPath(branch));
      if (head.ref!=='refs/heads/'+branch || head.object?.sha!==expectedHead) throw new Error('branch_changed');
      const pull=await call('POST','/pulls',{title:'BOR Forge: reviewed coding lab example',head:branch,base:'main',draft:true,
        body:'One approved coding lab example. Review the diff and tests before any merge.'});
      if (!Number.isSafeInteger(pull.number) || pull.number<1 || pull.draft!==true || pull.merged_at!==null ||
          pull.state!=='open' || pull.merged===true ||
          pull.head?.sha!==expectedHead || pull.head?.ref!==branch ||
          String(pull.head?.repo?.id)!==ID || pull.head?.repo?.full_name!==REPOSITORY ||
          pull.base?.ref!=='main' || String(pull.base?.repo?.id)!==ID ||
          pull.base?.repo?.full_name!==REPOSITORY) throw new Error('unverified_draft');
      return {number:pull.number,draft:true,headSha:expectedHead,merged:false};
    },
  };
}
