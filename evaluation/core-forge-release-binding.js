// Offline release bookkeeping. Observations must come from a trusted verifier.
import {createHash} from 'node:crypto';

const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const numericId = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x);
const sha = x => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x);
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const identities = ['githubUserId', 'appId', 'installationId', 'repositoryId'];
const mergeFields = ['pullRequest', 'baseRef', 'baseSha', 'headSha', 'mergeMethod'];
const deployFields = ['environment', 'deploymentTarget', 'sourceSha', 'artifactDigest', 'previousVersionId'];

export function isForgeReleaseAction(action) {
  return action === 'forge.merge' || action === 'forge.deploy';
}

export function forgeReleaseProposal(scope, stepId, action, intent) {
  if (!scope || !intent || ![scope.userId, scope.workspaceId, scope.taskId, stepId].every(id) ||
      !identities.every(k => numericId(intent[k])) || !isForgeReleaseAction(action)) {
    throw Error('invalid_forge_release_intent');
  }
  if (action === 'forge.merge' && (!Number.isSafeInteger(intent.pullRequest) || intent.pullRequest < 1 ||
      intent.baseRef !== 'refs/heads/main' || !sha(intent.baseSha) || !sha(intent.headSha) ||
      intent.mergeMethod !== 'squash')) throw Error('invalid_forge_merge_intent');
  if (action === 'forge.deploy' && (!['staging', 'production'].includes(intent.environment) ||
      !id(intent.deploymentTarget) || !sha(intent.sourceSha) || !hex(intent.artifactDigest) ||
      !id(intent.previousVersionId))) throw Error('invalid_forge_deploy_intent');

  const repo = identities.map(k => intent[k]);
  const target = action === 'forge.merge' ? [intent.pullRequest, intent.baseRef] : [intent.environment, intent.deploymentTarget];
  const exact = (action === 'forge.merge' ? mergeFields : deployFields).map(k => intent[k]);
  const targetDigest = digest(['forge-release-target-v1', action, ...repo, ...target]);
  const actionDigest = digest(['forge-release-action-v1', action, targetDigest, ...exact]);
  return Object.freeze({userId: scope.userId, workspaceId: scope.workspaceId, taskId: scope.taskId,
    stepId, action, targetDigest, actionDigest});
}

export function assertForgeReleaseBinding(scope, event, action, approval, intent, observation) {
  const expected = forgeReleaseProposal(scope, event.stepId, action, intent);
  if (!approval?.proposal || Object.keys(expected).some(k => expected[k] !== approval.proposal[k]) ||
      event.admissionRef !== 'forge-release:' + expected.actionDigest) {
    throw Error('forge_release_approval_mismatch');
  }
  if (observation?.verified !== true || observation.userId !== scope.userId || observation.action !== action ||
      !Number.isSafeInteger(observation.observedAt) || observation.observedAt < 0 ||
      !Number.isSafeInteger(approval.now) || approval.now < observation.observedAt ||
      approval.now - observation.observedAt > 60_000) throw Error('forge_release_evidence_unverified');
  const evidence = forgeReleaseProposal(scope, event.stepId, action, observation);
  if (evidence.actionDigest !== expected.actionDigest) throw Error('forge_release_evidence_changed');
}
