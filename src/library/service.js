// Per-account file library on D1 + private R2. No locks: every write has its own
// object key and every state change is conditional, so failures can be retried.
import {blockedName, blockedBytes} from '../../public/file-kinds.js';

export const QUOTA_BYTES = 100_000_000;
export const MAX_FILE_BYTES = 20_000_000;
const STALE_MS = 900_000;
const TOMBSTONE_MS = 86_400_000;

export const libraryError = code => Object.assign(new Error('library_' + code), {code});
const hex = buffer => Array.from(new Uint8Array(buffer), v => v.toString(16).padStart(2, '0')).join('');

export function createLibraryService({db, bucket, clock = Date.now}) {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const many = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
  const owned = (account, id) => one('SELECT * FROM library_file WHERE account_id=? AND file_id=?', account, id);

  async function drop(row) {
    await run("UPDATE library_file SET state='deleting' WHERE file_id=?", row.file_id);
    // A slow writer may still land this object later, so sweep() deletes it again.
    await run('INSERT OR REPLACE INTO library_tombstone(object_key,delete_after_ms) VALUES(?,?)', row.object_key, clock() + TOMBSTONE_MS);
    await bucket.delete(row.object_key);
    await run("DELETE FROM library_file WHERE file_id=? AND state='deleting'", row.file_id);
  }

  // Finishes interrupted uploads and deletes. A failure here is retried next time.
  async function recover(account) {
    const rows = await many("SELECT * FROM library_file WHERE account_id=? AND (state='deleting' OR (state='reserved' AND created_at_ms<=?)) LIMIT 20", account, clock() - STALE_MS);
    for (const row of rows) {
      try {
        if (row.state === 'reserved' && (await bucket.head(row.object_key))?.size === row.size_bytes) {
          await run("UPDATE library_file SET state='ready' WHERE file_id=? AND state='reserved'", row.file_id);
        } else await drop(row);
      } catch { console.error('library_recovery_failed'); }
    }
  }

  return {
    async upload(account, name, bytes) {
      if (!name || name.length > 255 || /[\x00-\x1f\x7f]/.test(name) || !bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) throw libraryError('invalid');
      if (blockedName(name) || blockedBytes(bytes.subarray(0, 64), bytes.subarray(-1_000_000))) throw libraryError('blocked');
      await recover(account);
      const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
      const existing = await one('SELECT * FROM library_file WHERE account_id=? AND digest=?', account, digest);
      if (existing) {
        if (existing.state !== 'ready') throw libraryError('busy');
        return {fileId: existing.file_id, displayName: existing.display_name, sizeBytes: existing.size_bytes};
      }
      const id = crypto.randomUUID().replaceAll('-', '');
      const row = {file_id: id, object_key: 'library/' + id};
      try {
        await run("INSERT INTO library_file(file_id,account_id,digest,object_key,display_name,size_bytes,created_at_ms,state) VALUES(?,?,?,?,?,?,?,'reserved')",
          id, account, digest, row.object_key, name, bytes.byteLength, clock());
      } catch (error) {
        if (/library_quota/.test(error.message)) throw libraryError('quota');
        if (/UNIQUE/.test(error.message)) throw libraryError('busy');
        throw error;
      }
      try { await bucket.put(row.object_key, bytes); }
      catch (error) {
        await drop(row).catch(() => console.error('library_cleanup_deferred'));
        throw error;
      }
      await run("UPDATE library_file SET state='ready' WHERE file_id=? AND state='reserved'", id);
      if ((await owned(account, id))?.state !== 'ready') {
        await bucket.delete(row.object_key);
        throw libraryError('busy');
      }
      return {fileId: id, displayName: name, sizeBytes: bytes.byteLength};
    },

    async list(account, {search = '', limit = 30, offset = 0} = {}) {
      await recover(account);
      const usage = await one('SELECT COALESCE(SUM(size_bytes),0) AS used FROM library_file WHERE account_id=?', account);
      const files = await many("SELECT file_id AS fileId,display_name AS displayName,size_bytes AS sizeBytes,created_at_ms AS createdAtMs FROM library_file WHERE account_id=? AND state='ready' AND instr(lower(display_name),lower(?))>0 ORDER BY created_at_ms DESC,file_id LIMIT ? OFFSET ?", account, search, limit + 1, offset);
      return {quotaBytes: QUOTA_BYTES, usedBytes: usage.used, files: files.slice(0, limit), nextOffset: files.length > limit ? offset + limit : null};
    },

    async download(account, id) {
      const row = await owned(account, id);
      if (row?.state !== 'ready') return null;
      const object = await bucket.get(row.object_key);
      if (!object) throw libraryError('unavailable');
      return {body: object.body, sizeBytes: row.size_bytes, displayName: row.display_name};
    },

    async remove(account, id) {
      const row = await owned(account, id);
      if (!row) return false;
      if (row.state === 'reserved') throw libraryError('busy');
      await drop(row);
      return true;
    },

    // For account deletion: removes every file, including unfinished uploads.
    async purge(account) {
      for (const row of await many('SELECT * FROM library_file WHERE account_id=?', account)) await drop(row);
    },

    async sweep() {
      for (const {account_id} of await many("SELECT DISTINCT account_id FROM library_file WHERE state='deleting' OR (state='reserved' AND created_at_ms<=?) LIMIT 50", clock() - STALE_MS)) await recover(account_id);
      for (const {object_key} of await many('SELECT object_key FROM library_tombstone WHERE delete_after_ms<=? LIMIT 100', clock())) {
        await bucket.delete(object_key);
        await run('DELETE FROM library_tombstone WHERE object_key=?', object_key);
      }
    }
  };
}
