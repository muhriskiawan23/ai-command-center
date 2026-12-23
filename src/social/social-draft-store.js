// BOR Social Agent durable-draft candidate. Not route-registered and not production-migrated.
// Every operation is owner/workspace/session fenced. Drafts remain review-only and non-publishable.
import { createAutomationSessionWriteBoundary } from "../core/automation-session.js";
import { createSocialOwnerGuard } from "./social-owner-access.js";

const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const clockValue = value => Number.isSafeInteger(value) && value >= 0 && value <= 253402300799;
const digest = async value => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
};
const guard = (db, condition, ...values) =>
  db.prepare("SELECT CASE WHEN (" + condition + ") THEN 1 ELSE abs(-9223372036854775808) END AS social_guard").bind(...values);

function validateDraft(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.version !== 1 || !id(value.id) || !id(value.briefId) ||
      value.status !== "needs_owner_review" || value.publishable !== false ||
      value.reviewRequired !== true || typeof value.caption !== "string" ||
      value.caption.length < 1 || value.caption.length > 5000 ||
      typeof value.callToAction !== "string" || value.callToAction.length > 240 ||
      !Array.isArray(value.hashtags) || value.hashtags.length > 20 ||
      !value.hashtags.every(tag => typeof tag === "string" && /^#[A-Za-z0-9_]{1,50}$/.test(tag)) ||
      !value.variants || typeof value.variants !== "object" || Array.isArray(value.variants) ||
      Object.keys(value.variants).length > 6 ||
      !Object.entries(value.variants).every(([platform, caption]) =>
        ["instagram", "tiktok", "youtube", "linkedin", "facebook", "x"].includes(platform) &&
        typeof caption === "string" && caption.length >= 1 && caption.length <= 5000)) {
    throw new TypeError("invalid_social_draft");
  }
  const clean = {
    version: 1, id: value.id, briefId: value.briefId, status: "needs_owner_review",
    publishable: false, caption: value.caption, callToAction: value.callToAction,
    hashtags: [...new Set(value.hashtags)], variants: { ...value.variants }, reviewRequired: true
  };
  const json = JSON.stringify(clean);
  if (json.length > 16000) throw new TypeError("social_draft_too_large");
  return { value: Object.freeze(clean), json };
}

export function createD1SocialDraftStore(db, {
  now = () => Math.floor(Date.now() / 1000),
  expectedPrincipal,
  ownerUserId,
  retentionSeconds = 90 * 24 * 60 * 60
} = {}) {
  if (!Number.isSafeInteger(retentionSeconds) || retentionSeconds < 86400 || retentionSeconds > 365 * 86400)
    throw new TypeError("invalid_social_retention");
  const withSession = createAutomationSessionWriteBoundary(db, { now, expectedPrincipal });
  const requireOwner = createSocialOwnerGuard({ ownerUserId });
  const withOwnerSession = (request, operation) => withSession(request, async (principal, scoped) => {
    requireOwner(principal);
    return operation(principal, scoped);
  });
  const clock = () => { const value = now(); if (!clockValue(value)) throw new Error("invalid_server_clock"); return value; };

  async function confirmConsent(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 3 || !id(input.workspaceId) || !id(input.consentId) ||
        input.confirmed !== true) throw new TypeError("explicit_social_consent_required");
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      const workspace = await scoped.prepare("SELECT 1 AS ok FROM core_workspaces WHERE user_id=? AND id=?")
        .bind(principal.subjectId, input.workspaceId).first();
      if (!workspace) return null;
      const prior = await scoped.prepare("SELECT consent_version FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=?")
        .bind(principal.subjectId, input.workspaceId, input.consentId).first();
      const version = (prior?.consent_version ?? 0) + 1;
      if (!Number.isSafeInteger(version) || version > 1000000) throw new Error("social_consent_version_exhausted");
      const eventId = "consent:" + await digest(JSON.stringify([principal.subjectId, input.workspaceId, input.consentId, version, principal.sessionRef, at]));
      await scoped.batch([
        guard(scoped, "EXISTS (SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?)", principal.subjectId, input.workspaceId),
        scoped.prepare(`INSERT INTO social_draft_consents
          (user_id,workspace_id,consent_id,consent_version,session_ref,status,confirmed_at,revoked_at)
          VALUES(?,?,?,?,?,'active',?,NULL)
          ON CONFLICT(user_id,workspace_id,consent_id) DO UPDATE SET
          consent_version=excluded.consent_version,session_ref=excluded.session_ref,status='active',
          confirmed_at=excluded.confirmed_at,revoked_at=NULL`)
          .bind(principal.subjectId, input.workspaceId, input.consentId, version, principal.sessionRef, at),
        scoped.prepare(`INSERT INTO social_draft_audit
          (user_id,workspace_id,event_id,consent_id,consent_version,action,session_ref,created_at)
          VALUES(?,?,?,?,?,'consent_confirmed',?,?)`)
          .bind(principal.subjectId, input.workspaceId, eventId, input.consentId, version, principal.sessionRef, at),
        guard(scoped, "EXISTS (SELECT 1 FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='active' AND session_ref=?)",
          principal.subjectId, input.workspaceId, input.consentId, version, principal.sessionRef)
      ]);
      return Object.freeze({ workspaceId: input.workspaceId, consentId: input.consentId, consentVersion: version, status: "active" });
    });
  }

  async function revokeConsent(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 2 || !id(input.workspaceId) || !id(input.consentId))
      throw new TypeError("invalid_social_consent_revocation");
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      const current = await scoped.prepare("SELECT consent_version,status FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND session_ref=?")
        .bind(principal.subjectId, input.workspaceId, input.consentId, principal.sessionRef).first();
      if (!current || current.status !== "active") return null;
      const eventId = "revoke:" + await digest(JSON.stringify([principal.subjectId, input.workspaceId, input.consentId, current.consent_version, principal.sessionRef, at]));
      await scoped.batch([
        guard(scoped, "EXISTS (SELECT 1 FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='active' AND session_ref=?)",
          principal.subjectId, input.workspaceId, input.consentId, current.consent_version, principal.sessionRef),
        scoped.prepare("UPDATE social_draft_consents SET status='revoked',revoked_at=? WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='active' AND session_ref=?")
          .bind(at, principal.subjectId, input.workspaceId, input.consentId, current.consent_version, principal.sessionRef),
        scoped.prepare(`INSERT INTO social_draft_audit
          (user_id,workspace_id,event_id,consent_id,consent_version,action,session_ref,created_at)
          VALUES(?,?,?,?,?,'consent_revoked',?,?)`)
          .bind(principal.subjectId, input.workspaceId, eventId, input.consentId, current.consent_version, principal.sessionRef, at),
        guard(scoped, "EXISTS (SELECT 1 FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='revoked' AND revoked_at=? AND session_ref=?)",
          principal.subjectId, input.workspaceId, input.consentId, current.consent_version, at, principal.sessionRef)
      ]);
      return Object.freeze({ consentId: input.consentId, consentVersion: current.consent_version, status: "revoked" });
    });
  }

  async function saveDraft(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 5 || !id(input.workspaceId) || !id(input.consentId) ||
        !id(input.idempotencyKey) || !Number.isSafeInteger(input.expectedRevision) ||
        input.expectedRevision < 0 || input.expectedRevision > 512)
      throw new TypeError("invalid_social_draft_write");
    const draft = validateDraft(input.draft);
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      const consent = await scoped.prepare("SELECT consent_version FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND status='active' AND session_ref=?")
        .bind(principal.subjectId, input.workspaceId, input.consentId, principal.sessionRef).first();
      if (!consent) return null;
      const workspace = await scoped.prepare("SELECT 1 AS ok FROM core_workspaces WHERE user_id=? AND id=?")
        .bind(principal.subjectId, input.workspaceId).first();
      if (!workspace) return null;
      const requestDigest = await digest(JSON.stringify([1, input.workspaceId, input.consentId, input.expectedRevision, draft.json]));
      const prior = await scoped.prepare("SELECT request_digest,draft_id,revision FROM social_draft_idempotency WHERE user_id=? AND workspace_id=? AND idempotency_key=?")
        .bind(principal.subjectId, input.workspaceId, input.idempotencyKey).first();
      if (prior) {
        if (prior.request_digest !== requestDigest || prior.draft_id !== draft.value.id) throw new Error("social_idempotency_conflict");
        return Object.freeze({ draftId: prior.draft_id, revision: prior.revision, replayed: true, publishable: false });
      }
      const current = await scoped.prepare("SELECT current_revision,created_at,expires_at FROM social_drafts WHERE user_id=? AND workspace_id=? AND draft_id=?")
        .bind(principal.subjectId, input.workspaceId, draft.value.id).first();
      const actualRevision = current?.current_revision ?? 0;
      if (actualRevision !== input.expectedRevision) throw new Error("social_stale_revision");
      if (current && current.expires_at <= at) throw new Error("social_draft_expired");
      const revision = actualRevision + 1;
      if (revision > 512) throw new Error("social_revision_limit");
      const expiresAt = current?.expires_at ?? at + retentionSeconds;
      const eventId = "draft:" + await digest(JSON.stringify([principal.subjectId, input.workspaceId, draft.value.id, revision, requestDigest]));
      const scope = [principal.subjectId, input.workspaceId, draft.value.id];
      await scoped.batch([
        guard(scoped, `EXISTS (SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?)
          AND EXISTS (SELECT 1 FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='active' AND session_ref=?)
          AND NOT EXISTS (SELECT 1 FROM social_draft_idempotency WHERE user_id=? AND workspace_id=? AND idempotency_key=?)
          AND ((?=0 AND NOT EXISTS (SELECT 1 FROM social_drafts WHERE user_id=? AND workspace_id=? AND draft_id=?))
            OR EXISTS (SELECT 1 FROM social_drafts WHERE user_id=? AND workspace_id=? AND draft_id=? AND current_revision=? AND expires_at>?))`,
          principal.subjectId, input.workspaceId, principal.subjectId, input.workspaceId, input.consentId, consent.consent_version, principal.sessionRef,
          principal.subjectId, input.workspaceId, input.idempotencyKey, input.expectedRevision,
          principal.subjectId, input.workspaceId, draft.value.id, principal.subjectId, input.workspaceId, draft.value.id, input.expectedRevision, at),
        scoped.prepare(`INSERT INTO social_drafts
          (user_id,workspace_id,draft_id,current_revision,status,created_at,updated_at,expires_at)
          VALUES(?,?,?,0,'needs_owner_review',?,?,?)
          ON CONFLICT(user_id,workspace_id,draft_id) DO NOTHING`)
          .bind(...scope, at, at, expiresAt),
        scoped.prepare(`INSERT INTO social_draft_revisions
          (user_id,workspace_id,draft_id,revision,payload_json,payload_digest,created_at)
          VALUES(?,?,?,?,?,?,?)`)
          .bind(...scope, revision, draft.json, await digest(draft.json), at),
        scoped.prepare("UPDATE social_drafts SET current_revision=?,updated_at=? WHERE user_id=? AND workspace_id=? AND draft_id=? AND current_revision=? AND expires_at>?")
          .bind(revision, at, ...scope, actualRevision, at),
        scoped.prepare(`INSERT INTO social_draft_idempotency
          (user_id,workspace_id,idempotency_key,request_digest,draft_id,revision,created_at)
          VALUES(?,?,?,?,?,?,?)`)
          .bind(principal.subjectId, input.workspaceId, input.idempotencyKey, requestDigest, draft.value.id, revision, at),
        scoped.prepare(`INSERT INTO social_draft_audit
          (user_id,workspace_id,event_id,consent_id,consent_version,action,session_ref,created_at)
          VALUES(?,?,?,?,?,'draft_revision_saved',?,?)`)
          .bind(principal.subjectId, input.workspaceId, eventId, input.consentId, consent.consent_version, principal.sessionRef, at),
        guard(scoped, `EXISTS (SELECT 1 FROM social_drafts WHERE user_id=? AND workspace_id=? AND draft_id=? AND current_revision=? AND status='needs_owner_review' AND expires_at>?)
          AND EXISTS (SELECT 1 FROM social_draft_revisions WHERE user_id=? AND workspace_id=? AND draft_id=? AND revision=? AND payload_digest=?)
          AND EXISTS (SELECT 1 FROM social_draft_idempotency WHERE user_id=? AND workspace_id=? AND idempotency_key=? AND request_digest=? AND draft_id=? AND revision=?)
          AND EXISTS (SELECT 1 FROM social_draft_consents WHERE user_id=? AND workspace_id=? AND consent_id=? AND consent_version=? AND status='active' AND session_ref=?)`,
          ...scope, revision, at, ...scope, revision, await digest(draft.json),
          principal.subjectId, input.workspaceId, input.idempotencyKey, requestDigest, draft.value.id, revision,
          principal.subjectId, input.workspaceId, input.consentId, consent.consent_version, principal.sessionRef)
      ]);
      return Object.freeze({ draftId: draft.value.id, revision, replayed: false, publishable: false, expiresAt });
    });
  }

  async function getDraft(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 2 || !id(input.workspaceId) || !id(input.draftId))
      throw new TypeError("invalid_social_draft_read");
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      const row = await scoped.prepare(`SELECT r.revision,r.payload_json,r.payload_digest,r.created_at,d.expires_at
        FROM social_drafts d JOIN social_draft_revisions r
        ON r.user_id=d.user_id AND r.workspace_id=d.workspace_id AND r.draft_id=d.draft_id AND r.revision=d.current_revision
        WHERE d.user_id=? AND d.workspace_id=? AND d.draft_id=? AND d.expires_at>?`)
        .bind(principal.subjectId, input.workspaceId, input.draftId, at).first();
      if (!row) return null;
      if (await digest(row.payload_json) !== row.payload_digest) throw new Error("social_draft_integrity_failure");
      return Object.freeze({ draftId: input.draftId, revision: row.revision, draft: Object.freeze(JSON.parse(row.payload_json)), expiresAt: row.expires_at });
    });
  }

  async function listRevisions(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 3 || !id(input.workspaceId) || !id(input.draftId) ||
        !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 50)
      throw new TypeError("invalid_social_revision_list");
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      const rows = await scoped.prepare(`SELECT r.revision,r.payload_json,r.payload_digest,r.created_at
        FROM social_drafts d JOIN social_draft_revisions r
        ON r.user_id=d.user_id AND r.workspace_id=d.workspace_id AND r.draft_id=d.draft_id
        WHERE d.user_id=? AND d.workspace_id=? AND d.draft_id=? AND d.expires_at>?
        ORDER BY r.revision DESC LIMIT ?`)
        .bind(principal.subjectId, input.workspaceId, input.draftId, at, input.limit).all();
      const revisions = [];
      for (const row of rows.results) {
        if (await digest(row.payload_json) !== row.payload_digest) throw new Error("social_draft_integrity_failure");
        revisions.push(Object.freeze({
          revision: row.revision, createdAt: row.created_at,
          draft: Object.freeze(JSON.parse(row.payload_json))
        }));
      }
      return Object.freeze({ draftId: input.draftId, revisions: Object.freeze(revisions) });
    });
  }

  async function purgeExpired(request, input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 1 || !id(input.workspaceId))
      throw new TypeError("invalid_social_retention_request");
    return withOwnerSession(request, async (principal, scoped) => {
      const at = clock();
      await scoped.batch([
        scoped.prepare("DELETE FROM social_drafts WHERE user_id=? AND workspace_id=? AND expires_at<=?")
          .bind(principal.subjectId, input.workspaceId, at)
      ]);
      return Object.freeze({ workspaceId: input.workspaceId, purged: true });
    });
  }

  return Object.freeze({ confirmConsent, revokeConsent, saveDraft, getDraft, listRevisions, purgeExpired });
}
