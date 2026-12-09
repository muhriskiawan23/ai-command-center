// Server-side contract. This module is not wired to a live GitHub API or a public route.
const REPO = 'muhriskiawan23/bor-ai-coding-lab';
const REPO_ID = '1481415876';
const BASE = 'main';
const FIXTURE = 'english-greeting';
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;

export function makeDraftPublisher({ github, loadReviewedRun, consumeApproval, sessionIsCurrent, now = Date.now }) {
  // A trusted server resolver must validate the exact admitted session, not
  // merely the GitHub account ID. Missing integration denies all publication.
  return async function publish({ session, runId, approvalId } = {}) {
    if (!session || session.authenticated !== true || session.githubUserId !== '308138823' ||
        typeof runId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(runId) ||
        typeof approvalId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(approvalId)) {
      return { ok: false, phase: 'authorization' };
    }
    const admitted = Object.freeze({ ...session });
    const active = async () => typeof sessionIsCurrent === 'function' &&
      session.authenticated === true && session.githubUserId === admitted.githubUserId &&
      session.sessionRef === admitted.sessionRef && typeof admitted.sessionRef === 'string' &&
      admitted.sessionRef.length > 0 && await sessionIsCurrent(admitted) === true;
    let phase = 'authorization';
    let branch;
    try {
      // These dependencies must resolve the server-side run and approval, not JSON supplied by the browser.
      if (!await active()) return { ok: false, phase };
      phase = 'review';
      const rawRun = await loadReviewedRun(runId);
      const run = rawRun && Object.freeze({ ...rawRun });
      if (!run || run.id !== runId || run.githubUserId !== session.githubUserId || run.repositoryId !== REPO_ID ||
          run.repository !== REPO || run.task !== FIXTURE || run.passed !== true || run.reviewed !== true ||
          !SHA.test(run.baseSha) || !DIGEST.test(run.patchDigest) || !Number.isSafeInteger(run.expiresAt) || run.expiresAt <= now()) {
        return { ok: false, phase };
      }
      const valid = async () => await active() && run.expiresAt > now() &&
        Object.keys(run).every(key => rawRun[key] === run[key]);
      if (!await valid()) return { ok: false, phase };
      phase = 'repository';
      const target = await github.readRepository(REPO);
      if (!target || String(target.id) !== REPO_ID || target.name !== REPO || target.private !== true ||
          target.defaultBranch !== BASE || target.headSha !== run.baseSha) {
        return { ok: false, phase };
      }

      if (!await valid()) return { ok: false, phase };
      phase = 'approval';
      const intent = { runId, githubUserId: session.githubUserId, repositoryId: REPO_ID,
        baseSha: run.baseSha, patchDigest: run.patchDigest, sessionRef: admitted.sessionRef, action: 'create-draft-pr' };
      if (await consumeApproval(approvalId, Object.freeze(intent)) !== true || !await valid()) return { ok: false, phase };

      // The GitHub adapter must enforce the same repository scope. These calls
      // never target main for a write, and there is no merge or overwrite API here.
      const safeBranch = 'forge/review-' + run.patchDigest.slice(0, 12);
      branch = safeBranch;
      phase = 'branch';
      if (await github.createBranch({ repository: REPO, branch, baseSha: run.baseSha }) !== true) {
        return { ok: false, phase, branch, partial: true };
      }

      if (!await valid()) return { ok: false, phase: 'branch', branch, partial: true };
      phase = 'commit';
      const commit = await github.writeReviewedCommit({ repository: REPO, branch, expectedHead: run.baseSha,
        runId, patchDigest: run.patchDigest });
      if (!commit || !SHA.test(commit.sha) || commit.parentSha !== run.baseSha || commit.patchDigest !== run.patchDigest) {
        return { ok: false, phase, branch, partial: true };
      }

      if (!await valid()) return { ok: false, phase: 'commit', branch, partial: true };
      phase = 'draft';
      const pr = await github.openDraft({ repository: REPO, base: BASE, branch, expectedHead: commit.sha });
      if (!pr || pr.draft !== true || pr.headSha !== commit.sha || pr.merged !== false ||
          !Number.isSafeInteger(pr.number) || pr.number < 1) return { ok: false, phase, branch, partial: true };
      if (!await valid()) return { ok: false, phase, branch, partial: true };
      return { ok: true, phase, branch, commit: commit.sha, pullRequest: pr.number,
        url: 'https://github.com/' + REPO + '/pull/' + pr.number };
    } catch (error) {
      // Do not retry or remove branches automatically. Report no raw API data.
      const known = ['read_ref','read_commit','create_tree','create_commit','commit_on_branch','update_ref','create_ref','create_draft','read_repo'];
      const knownVerification = ['review_digest_mismatch','branch_changed','invalid_parent','invalid_tree','invalid_commit','unverified_update','unverified_draft','graphql_commit_rejected'];
      const diagnostic = error?.message === 'github_rejected' && known.includes(error.operation) &&
        Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
        ? { operation: error.operation, status: error.status }
        : knownVerification.includes(error?.message) ? { verification: error.message } : null;
      return { ok: false, phase, ...(branch ? { branch, partial: true } : {}), ...(diagnostic ? { diagnostic } : {}) };
    }
  };
}
