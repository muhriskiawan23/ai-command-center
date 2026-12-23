// BOR Social Agent owner-only authorization primitive.
// Server-side only. The owner ID must come from a deployment secret/config;
// absence or invalid configuration fails closed. This does not register routes.
const validId = value =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const validSessionRef = value =>
  typeof value === "string" &&
  /^automation-session:[a-f0-9]{64}$/.test(value);

export function createSocialOwnerGuard({ ownerUserId } = {}) {
  if (!validId(ownerUserId)) {
    throw new Error("social_owner_configuration_required");
  }

  return function requireSocialOwner(principal) {
    if (!principal || typeof principal !== "object" ||
        principal.kind !== "user" ||
        !validId(principal.subjectId) ||
        principal.subjectId !== ownerUserId ||
        !validSessionRef(principal.sessionRef) ||
        !Number.isSafeInteger(principal.expiresAt) ||
        principal.expiresAt <= 0) {
      throw new Error("social_owner_only");
    }

    // Return a narrow immutable authorization result; never accept owner
    // identity from request bodies, query parameters, or client headers.
    return Object.freeze({
      kind: "social_owner",
      subjectId: principal.subjectId,
      sessionRef: principal.sessionRef,
      expiresAt: principal.expiresAt
    });
  };
}
