import test from "node:test";
import assert from "node:assert/strict";
import { createSocialOwnerGuard } from "../src/social/social-owner-access.js";

const ownerUserId = "bor-owner-user";
const ownerPrincipal = Object.freeze({
  kind: "user",
  subjectId: ownerUserId,
  sessionRef: "automation-session:" + "a".repeat(64),
  expiresAt: 1893456000
});

test("Social Agent owner guard admits only the configured authenticated owner", () => {
  const requireOwner = createSocialOwnerGuard({ ownerUserId });
  const admitted = requireOwner(ownerPrincipal);
  assert.deepEqual(admitted, {
    kind: "social_owner",
    subjectId: ownerUserId,
    sessionRef: ownerPrincipal.sessionRef,
    expiresAt: ownerPrincipal.expiresAt
  });
  assert.ok(Object.isFrozen(admitted));
});

test("Social Agent owner guard fails closed when owner configuration is absent or malformed", () => {
  assert.throws(() => createSocialOwnerGuard(), /social_owner_configuration_required/);
  assert.throws(() => createSocialOwnerGuard({ ownerUserId: "" }), /social_owner_configuration_required/);
  assert.throws(() => createSocialOwnerGuard({ ownerUserId: "owner with spaces" }), /social_owner_configuration_required/);
});

test("Social Agent owner guard rejects unauthenticated and non-owner principals", () => {
  const requireOwner = createSocialOwnerGuard({ ownerUserId });
  assert.throws(() => requireOwner(null), /social_owner_only/);
  assert.throws(() => requireOwner({ ...ownerPrincipal, kind: "guest" }), /social_owner_only/);
  assert.throws(() => requireOwner({ ...ownerPrincipal, subjectId: "another-user" }), /social_owner_only/);
});

test("Social Agent owner guard rejects malformed or missing session fences", () => {
  const requireOwner = createSocialOwnerGuard({ ownerUserId });
  assert.throws(() => requireOwner({ ...ownerPrincipal, sessionRef: "raw-session-token" }), /social_owner_only/);
  assert.throws(() => requireOwner({ ...ownerPrincipal, sessionRef: undefined }), /social_owner_only/);
  assert.throws(() => requireOwner({ ...ownerPrincipal, expiresAt: 0 }), /social_owner_only/);
});
