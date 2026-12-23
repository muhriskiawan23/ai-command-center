// Native local Workerd/D1 proof for BOR Social Agent draft persistence.
// Uses an ephemeral Miniflare D1 database only. No production config, credentials,
// routes, provider calls, remote database, publishing, or deployment.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createSocialBrief, createSocialDraft } from "../../src/social/social-agent.js";
import { createD1SocialDraftStore } from "../../src/social/social-draft-store.js";
import { createAutomationSessionResolver } from "../../src/core/automation-session.js";

const wranglerBin = process.env.BOR_LOCAL_WRANGLER;
assert.ok(wranglerBin?.startsWith("/"), "absolute pinned local Wrangler binary required");
const wranglerRequire = createRequire(wranglerBin);
const wranglerPackage = wranglerRequire.resolve("wrangler/package.json");
const { Miniflare, convertV4MiniflareOptions } = createRequire(wranglerPackage)("miniflare");
const { unstable_splitSqlQuery } = await import(pathToFileURL(join(dirname(wranglerPackage), "wrangler-dist/cli.js")).href);
assert.equal(typeof unstable_splitSqlQuery, "function");
assert.equal(typeof Miniflare, "function");
assert.equal(typeof convertV4MiniflareOptions, "function");

const mf = new Miniflare(convertV4MiniflareOptions({
  name: "bor-social-native-d1-qa",
  modules: true,
  script: 'export default { fetch() { return new Response("local QA only"); } };',
  compatibilityDate: "2026-10-28",
  d1Databases: { DB: randomUUID() },
  d1Persist: false
}));

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
const nowStart = Math.floor(Date.now() / 1000);
let now = nowStart;
const clock = () => now;
const tokenOwner = "A".repeat(43);
const tokenOther = "B".repeat(43);
const origin = "https://social-native.test";
const request = token => new Request(origin + "/social-drafts", {
  method: "POST",
  headers: { Origin: origin, Cookie: "__Host-borai_session=" + token }
});
const makeDraft = caption => {
  const brief = createSocialBrief({
    id: "brief-native", topic: "AI productivity", objective: "educate",
    audience: "founders", language: "English", tone: "clear",
    contentType: "short_video", platforms: ["instagram", "tiktok"]
  });
  return createSocialDraft({
    id: "draft-native", brief, caption,
    callToAction: "Learn more", hashtags: ["#BORAI"],
    variants: { instagram: caption, tiktok: caption }
  });
};

try {
  const db = await mf.getD1Database("DB");
  const schemaStatements = unstable_splitSqlQuery([
    read("migrations/0001_auth_and_chat.sql"),
    read("evaluation/core-workspace-schema.sql"),
    read("evaluation/social-draft-schema.sql")
  ].join("\n"));
  const schemaResults = await db.batch(schemaStatements.map(sql => db.prepare(sql)));
  assert.ok(schemaResults.every(result => result.success === true));

  await db.prepare("INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)")
    .bind("owner", "owner@example.invalid", now, now).run();
  await db.prepare("INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)")
    .bind("other", "other@example.invalid", now, now).run();
  await db.prepare("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)")
    .bind("workspace-owner", "owner", "Owner workspace", now).run();
  await db.prepare("INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)")
    .bind("workspace-other", "other", "Other workspace", now).run();
  await db.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)")
    .bind(hash(tokenOwner), "owner", now - 10, now + 365 * 86400).run();
  await db.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)")
    .bind(hash(tokenOther), "other", now - 10, now + 365 * 86400).run();

  const resolver = createAutomationSessionResolver(db, { now: clock });
  const ownerRequest = request(tokenOwner);
  const ownerPrincipal = await resolver(ownerRequest);
  assert.ok(ownerPrincipal?.sessionRef?.startsWith("automation-session:"));
  const store = createD1SocialDraftStore(db, { now: clock, expectedPrincipal: ownerPrincipal, ownerUserId: "owner" });

  await assert.rejects(
    store.confirmConsent(ownerRequest, {
      workspaceId: "workspace-owner", consentId: "social", confirmed: false
    }),
    /explicit_social_consent_required/
  );

  const consent = await store.confirmConsent(ownerRequest, {
    workspaceId: "workspace-owner", consentId: "social", confirmed: true
  });
  assert.equal(consent.status, "active");
  assert.equal(consent.consentVersion, 1);

  const write = {
    workspaceId: "workspace-owner", consentId: "social",
    idempotencyKey: "native-write-1", expectedRevision: 0,
    draft: makeDraft("Native D1 first revision")
  };
  const first = await store.saveDraft(ownerRequest, write);
  assert.equal(first.revision, 1);
  assert.equal(first.publishable, false);
  assert.equal((await store.saveDraft(ownerRequest, write)).replayed, true);

  const second = await store.saveDraft(ownerRequest, {
    ...write, idempotencyKey: "native-write-2", expectedRevision: 1,
    draft: makeDraft("Native D1 second revision")
  });
  assert.equal(second.revision, 2);

  const current = await store.getDraft(ownerRequest, {
    workspaceId: "workspace-owner", draftId: "draft-native"
  });
  assert.equal(current.revision, 2);
  assert.equal(current.draft.caption, "Native D1 second revision");
  assert.equal(current.draft.publishable, false);

  const history = await store.listRevisions(ownerRequest, {
    workspaceId: "workspace-owner", draftId: "draft-native", limit: 10
  });
  assert.deepEqual(history.revisions.map(item => item.revision), [2, 1]);
  assert.equal(history.revisions[1].draft.caption, "Native D1 first revision");

  const otherPrincipal = await resolver(request(tokenOther));
  const otherStore = createD1SocialDraftStore(db, { now: clock, expectedPrincipal: otherPrincipal, ownerUserId: "owner" });
  await assert.rejects(otherStore.getDraft(request(tokenOther), {
    workspaceId: "workspace-owner", draftId: "draft-native"
  }), /social_owner_only/);
  assert.equal(await store.getDraft(request(tokenOther), {
    workspaceId: "workspace-owner", draftId: "draft-native"
  }), null);

  const revoked = await store.revokeConsent(ownerRequest, {
    workspaceId: "workspace-owner", consentId: "social"
  });
  assert.equal(revoked.status, "revoked");
  assert.equal(await store.saveDraft(ownerRequest, {
    ...write, idempotencyKey: "native-write-after-revoke",
    expectedRevision: 2, draft: makeDraft("Must not persist")
  }), null);

  // Backdate only this synthetic draft row. Keep the session clock aligned with
  // Workerd's real SQLite unixepoch() so the session fence remains meaningful.
  await db.prepare("UPDATE social_drafts SET created_at=?,updated_at=?,expires_at=? WHERE user_id=? AND workspace_id=? AND draft_id=?")
    .bind(nowStart - 2, nowStart - 2, nowStart - 1, "owner", "workspace-owner", "draft-native").run();
  const purge = await store.purgeExpired(ownerRequest, { workspaceId: "workspace-owner" });
  assert.equal(purge.purged, true);
  const remaining = await db.prepare("SELECT COUNT(*) AS count FROM social_drafts").first();
  assert.equal(remaining.count, 0);
  const audit = await db.prepare("SELECT action FROM social_draft_audit").all();
  assert.deepEqual(audit.results.map(row => row.action).sort(), [
    "consent_confirmed", "consent_revoked", "draft_revision_saved", "draft_revision_saved"
  ]);
  const orphanRevisions = await db.prepare(`SELECT COUNT(*) AS count FROM social_draft_revisions r
    LEFT JOIN social_drafts d ON d.user_id=r.user_id AND d.workspace_id=r.workspace_id AND d.draft_id=r.draft_id
    WHERE d.draft_id IS NULL`).first();
  assert.equal(orphanRevisions.count, 0);

  // Prove D1 batch rollback semantics independently of the SQLite unit adapter.
  await db.exec("CREATE TABLE native_batch_rollback_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  await assert.rejects(db.batch([
    db.prepare("INSERT INTO native_batch_rollback_probe(id,value) VALUES(?,?)").bind(1, "must rollback"),
    db.prepare("INSERT INTO native_batch_rollback_probe(id,value) VALUES(?,?)").bind(1, "duplicate")
  ]));
  const rolledBack = await db.prepare("SELECT COUNT(*) AS count FROM native_batch_rollback_probe").first();
  assert.equal(rolledBack.count, 0);

  console.log(JSON.stringify({
    runtime: "ephemeral Miniflare native D1",
    checks: [
      "real D1 schema installation and foreign keys",
      "explicit consent admission",
      "owner-scoped durable write and revision history",
      "idempotent retry",
      "cross-owner and cross-workspace read isolation",
      "consent revocation blocks writes",
      "retention purge",
      "audit integrity",
      "native D1 batch rollback"
    ],
    passed: 9,
    productionDatabase: false,
    remoteCloudflare: false,
    providerCalls: 0,
    publishing: false
  }, null, 2));
} finally {
  await mf.dispose();
}
