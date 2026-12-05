// Offline approval-binding prototype. Trusted server must authenticate the owner,
// display the exact proposal, verify consent and recompute the action digest.
// Consumption is bookkeeping, not authorization to dispatch an external action.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const clock=x=>Number.isSafeInteger(x)&&x>=0;
const actions=new Set(['forge.commit','forge.pull_request','forge.merge','forge.deploy']);
const where='user_id=? AND workspace_id=? AND task_id=? AND approval_id=?';
function binding(p){
 if(!p||![p.userId,p.workspaceId,p.taskId,p.stepId].every(id)||!actions.has(p.action)||
    !hash(p.targetDigest)||!hash(p.actionDigest))throw Error('invalid_proposal');
 // The digests represent independently canonicalized target and exact action bytes.
 return createHash('sha256').update(JSON.stringify([1,p.userId,p.workspaceId,p.taskId,p.stepId,p.action,p.targetDigest,p.actionDigest])).digest('hex');
}
// Separate domain: an Agent receipt cannot consume a Forge approval.
export const agentApprovalSnapshotDigest=state=>createHash('sha256').update(JSON.stringify(['agent-approval-snapshot-v1',state])).digest('hex');
export function agentApprovalProposalDigest(p){
 if(!p||![p.userId,p.workspaceId,p.taskId,p.stepId,p.action,p.runId,p.admissionRef].every(id)||
    !p.action.startsWith('agent.')||p.action.length<=6||!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<0||p.expectedRevision>=512||
    ![p.targetDigest,p.actionDigest,p.snapshotDigest].every(hash))throw Error('invalid_agent_proposal');
 return createHash('sha256').update(JSON.stringify(['agent-approval-v1',p.userId,p.workspaceId,p.taskId,p.stepId,p.action,p.expectedRevision,p.snapshotDigest,p.targetDigest,p.actionDigest,p.runId,p.admissionRef])).digest('hex');
}
export function createApprovalStore(db){return createBoundApprovalStore(db,binding);}
// Trusted issuer only: authentication, displayed action bytes, permission and
// explicit confirmation must be established outside this offline store.
export function createAgentApprovalStore(db){return createBoundApprovalStore(db,agentApprovalProposalDigest);}
function createBoundApprovalStore(db,binding){
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
 return Object.freeze({
  recordVerifiedApproval(p,approvalId,now,expiresAt){
   const digest=binding(p);
   if(!id(approvalId)||!clock(now)||!clock(expiresAt)||expiresAt<=now||expiresAt-now>900000)throw Error('invalid_approval');
   db.prepare('INSERT INTO core_action_approvals(user_id,workspace_id,task_id,approval_id,proposal_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?,?)').run(p.userId,p.workspaceId,p.taskId,approvalId,digest,now,expiresAt);
   return digest;
  },
  consume(p,approvalId,now){
   const digest=binding(p);
   if(!id(approvalId)||!clock(now))throw Error('invalid_approval');
   // A single conditional update prevents competing consumers from using one approval.
   const result=db.prepare('UPDATE core_action_approvals SET consumed_at=? WHERE '+where+' AND proposal_digest=? AND consumed_at IS NULL AND issued_at<=? AND expires_at>?').run(now,p.userId,p.workspaceId,p.taskId,approvalId,digest,now,now);
   return result.changes===1;
  }
 });
}
