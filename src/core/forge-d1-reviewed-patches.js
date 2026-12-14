import {createHash} from 'node:crypto';

const maxPatchBytes=180000;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const revision=x=>Number.isSafeInteger(x)&&x>=1&&x<=510;
const version=x=>Number.isSafeInteger(x)&&x>=1&&x<=512;
const isDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const limit=x=>Number.isSafeInteger(x)&&x>=1&&x<=maxPatchBytes;
const scopedArtifact=`JOIN core_artifact_versions v ON v.user_id=p.user_id AND v.workspace_id=p.workspace_id AND v.artifact_id=p.artifact_id AND v.version=p.artifact_version AND v.digest=p.digest
 JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'`;

function snapshot(value,maxBytes){
 if ((value instanceof ArrayBuffer || value instanceof Uint8Array) && value.byteLength>maxBytes) return null;
 const bytes=value instanceof ArrayBuffer?new Uint8Array(value.slice(0)):value instanceof Uint8Array?new Uint8Array(value):
  Array.isArray(value)&&value.length<=maxBytes&&value.every(b=>Number.isInteger(b)&&b>=0&&b<=255)?Uint8Array.from(value):null;
 return bytes?.length>0&&bytes.length<=maxBytes?bytes:null;
}

// Writes are for the trusted review producer. Confirmation and dispatch use
// read-only lookups with independently authenticated, scoped principals.
export function createD1ForgeReviewedPatchStore(db){
 if(typeof db?.prepare!=='function')throw Error('forge_patch_store_unconfigured');
 return Object.freeze({
  async sealReviewedPatch(input){
   const {userId,workspaceId,taskId,stepId,expectedRevision,artifactId,version:artifactVersion,digest,baseSha,bytes}=input??{};
   if(![userId,workspaceId,taskId,stepId,artifactId].every(id)||!revision(expectedRevision)||!version(artifactVersion)||
      !isDigest(digest)||!sha(baseSha)||!(bytes instanceof Uint8Array)||!limit(bytes.byteLength))throw Error('invalid_forge_review_patch');
   const copy=new Uint8Array(bytes);
   if(hash(copy)!==digest)throw Error('forge_review_patch_digest_mismatch');
   const result=await db.prepare(`INSERT INTO core_forge_reviewed_patches(user_id,workspace_id,task_id,step_id,expected_revision,artifact_id,artifact_version,digest,base_sha,bytes)
     SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(
      SELECT 1 FROM core_artifact_versions v JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id
        AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'
      JOIN core_task_journals j ON j.user_id=v.user_id AND j.workspace_id=v.workspace_id
      WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=? AND j.task_id=? AND j.revision=?
     )`).bind(userId,workspaceId,taskId,stepId,expectedRevision,artifactId,artifactVersion,digest,baseSha,copy.buffer,
       userId,workspaceId,artifactId,artifactVersion,digest,taskId,expectedRevision).run();
   if(result?.success!==true||result.meta?.changes!==1)throw Error('forge_review_patch_not_sealed');
  },

  async loadReviewedArtifact(principal,scope){
   const {userId,workspaceId,taskId,stepId,expectedRevision,maxBytes}=scope??{};
   if(principal?.kind!=='user'||principal.subjectId!==userId||![userId,workspaceId,taskId,stepId].every(id)||!revision(expectedRevision)||!limit(maxBytes))return null;
   const row=await db.prepare(`SELECT p.artifact_id,p.artifact_version,p.digest,p.base_sha,p.bytes FROM core_forge_reviewed_patches p ${scopedArtifact}
      WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.step_id=? AND p.expected_revision=? AND length(p.bytes)<=?`)
     .bind(userId,workspaceId,taskId,stepId,expectedRevision,maxBytes).first();
   const bytes=snapshot(row?.bytes,maxBytes);
   if(!bytes||hash(bytes)!==row.digest)return null;
   return Object.freeze({artifactId:row.artifact_id,version:row.artifact_version,digest:row.digest,baseSha:row.base_sha,reviewed:true,bytes});
  },

  async readArtifactBytes(input){
   const {userId,workspaceId,artifactId,version:artifactVersion,digest,maxBytes}=input??{};
   if(![userId,workspaceId,artifactId].every(id)||!version(artifactVersion)||!isDigest(digest)||!limit(maxBytes))return null;
   const row=await db.prepare(`SELECT p.bytes FROM core_forge_reviewed_patches p ${scopedArtifact}
      WHERE p.user_id=? AND p.workspace_id=? AND p.artifact_id=? AND p.artifact_version=? AND p.digest=? AND length(p.bytes)<=?`)
     .bind(userId,workspaceId,artifactId,artifactVersion,digest,maxBytes).first();
   const bytes=snapshot(row?.bytes,maxBytes);
   return bytes&&hash(bytes)===digest?bytes:null;
  }
 });
}
