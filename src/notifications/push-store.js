// Staging-only store. Caller must supply verified owner and current session;
// no route, push sending, schedule mutation, or production flag is wired.
import {pushClock,pushOwner,pushSession,sealPushSubscription} from './push-subscription.js';

export const PUSH_DEVICE_LIMIT=5;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable=()=>new Error('push_storage_unavailable');
const metadata='id,provider,expires_at,created_at,updated_at';
function rows(result,max) {
  if (result?.success!==true || !Array.isArray(result.results) || result.results.length>max) throw unavailable();
  return result.results;
}
export function createPushSubscriptionStore(db,{owner,sessionHash,storageKey,now=Date.now}={}) {
  pushOwner(owner);pushSession(sessionHash);
  if (typeof db?.prepare!=='function') throw unavailable();
  const sql=(q,...args)=>db.prepare(q).bind(...args);
  const clock=()=>pushClock(now());
  const auth='EXISTS (SELECT 1 FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?)';
  const authArgs=at=>[owner,sessionHash,Math.floor(at/1000)];
  return Object.freeze({
    async register({subscription,confirm}={}) {
      if (confirm!==true) throw Error('push_consent_required');
      const sealed=await sealPushSubscription(storageKey,owner,sessionHash,subscription,clock());
      const at=clock();
      if (sealed.expiresAt!==null && sealed.expiresAt<=at) throw Error('invalid_push_subscription');
      // One guarded write: an endpoint can never silently transfer ownership.
      // The cap and session fence are checked atomically with the insert.
      // A repeated explicit registration by the same owner refreshes its cipher
      // and may rebind to the currently verified session without adding a device.
      const result=await sql(`INSERT INTO user_push_subscriptions
        (endpoint_digest,user_id,session_hash,id,provider,sealed,expires_at,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${auth} AND
          (EXISTS (SELECT 1 FROM user_push_subscriptions WHERE endpoint_digest=? AND user_id=?)
          OR (SELECT COUNT(*) FROM user_push_subscriptions WHERE user_id=?)<?)
        ON CONFLICT(endpoint_digest) DO UPDATE SET session_hash=excluded.session_hash,
          provider=excluded.provider,sealed=excluded.sealed,expires_at=excluded.expires_at,
          updated_at=excluded.updated_at
        WHERE user_push_subscriptions.user_id=excluded.user_id
          AND user_push_subscriptions.updated_at<=excluded.updated_at
        RETURNING ${metadata}`,
        sealed.digest,owner,sessionHash,crypto.randomUUID(),sealed.provider,sealed.sealed,sealed.expiresAt,at,at,
        ...authArgs(at),sealed.digest,owner,owner,PUSH_DEVICE_LIMIT).all();
      const found=rows(result,1);
      // Same generic response for device cap, foreign owner, expired session
      // or a stale clock; do not disclose whether another owner has an endpoint.
      if (!found.length) throw Error('push_registration_not_available');
      return found[0];
    },
    async list() {
      const at=clock();
      return rows(await sql(`SELECT ${metadata} FROM user_push_subscriptions
        WHERE user_id=? AND ${auth} ORDER BY updated_at DESC,id LIMIT ?`,
        owner,...authArgs(at),PUSH_DEVICE_LIMIT).all(),PUSH_DEVICE_LIMIT);
    },
    // Current browser lookup returns metadata only and is scoped to this
    // exact session. A matching old-session row must be explicitly renewed.
    async current(digest) {
      if (typeof digest!=='string'||!(/^[a-f0-9]{64}$/).test(digest)) throw Error('invalid_push_subscription');
      const at=clock();
      const result=await sql(`SELECT ${metadata} FROM user_push_subscriptions
        WHERE endpoint_digest=? AND user_id=? AND session_hash=? AND
        (expires_at IS NULL OR expires_at>?) AND ${auth}`,
        digest,owner,sessionHash,at,...authArgs(at)).all();
      return rows(result,1)[0]??null;
    },
    async revoke(id) {
      if (typeof id!=='string'||!UUID.test(id)) throw Error('invalid_push_subscription');
      const at=clock();
      const result=await sql(`DELETE FROM user_push_subscriptions WHERE user_id=? AND id=? AND ${auth}
        RETURNING id`,owner,id,...authArgs(at)).all();
      return rows(result,1).length===1;
    }
  });
}
