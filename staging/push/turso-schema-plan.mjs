// Code-only offline plan for the already-created empty Turso staging database.
// No remote calls, tokens, writes, or deployment. Use to review exact migrations.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {PILOT_TURSO_URL} from './turso-d1-adapter.mjs';
const files=['staging/push/0000_pilot_identity.sql','migrations/0001_auth_and_chat.sql','staging/automations/release-migrations/0001_user_reminders.sql','staging/push/0001_push_subscriptions.sql','staging/push/0002_push_outbox.sql'];
const db=new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=ON');
const migrations=files.map(path=>{const source=readFileSync(new URL('../../'+path,import.meta.url),'utf8'); db.exec(source);return {path,sha256:createHash('sha256').update(source).digest('hex')};});
const objects=db.prepare("SELECT type,name,tbl_name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('pilot_schema_invalid');
console.log(JSON.stringify({target:PILOT_TURSO_URL,mode:'offline-only',migrations,objects},null,2));db.close();
