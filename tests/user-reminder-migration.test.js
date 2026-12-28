import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const staging=read('../staging/automations/0001_user_reminders.sql');
const candidate=read('../staging/automations/release-migrations/0001_user_reminders.sql');
const setup=()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(read('../migrations/0001_auth_and_chat.sql'));
 db.exec(read('../tests/fixtures/user-reminder-legacy-migration.sql'));
 return db;
};
const legacy=db=>({
 ledger:db.prepare('SELECT * FROM d1_migrations ORDER BY id').all(),
 schema:db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name IN ('chat_files','messages') ORDER BY name").all(),
 files:db.prepare('SELECT * FROM chat_files').all(),
 messages:db.prepare('SELECT * FROM messages').all(),
 users:db.prepare('SELECT * FROM users').all(),
 conversations:db.prepare('SELECT * FROM conversations').all()
});

test('candidate is identical to tested staging schema except header and isolated from root migrations',()=>{
 assert.equal(candidate.split('\n').slice(1).join('\n'),staging.split('\n').slice(1).join('\n'));
 assert.deepEqual(readdirSync(new URL('../staging/automations/release-migrations/',import.meta.url)),['0001_user_reminders.sql']);
 assert.ok(!readdirSync(new URL('../migrations/',import.meta.url)).some(n=>n.includes('user_reminders')));
});

test('dedicated additive migration leaves legacy schema, rows and original ledger untouched',()=>{
 const db=setup();
 try{
  const before=legacy(db);
  db.exec('BEGIN');db.exec(candidate);db.exec('COMMIT');
  assert.deepEqual(legacy(db),before);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'user_reminder%' ORDER BY name").all().map(r=>r.name),['user_reminder_inbox','user_reminder_inbox_owner','user_reminders','user_reminders_due','user_reminders_owner','user_reminders_publish_due']);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{db.close();}
});

test('pre-existing incompatible reminder table fails rather than silently blessing schema',()=>{
 const db=setup();
 try{
  db.exec('CREATE TABLE user_reminder_inbox (wrong TEXT)');
  const before=legacy(db);
  db.exec('BEGIN');
  assert.throws(()=>db.exec(candidate),/already exists/);
  db.exec('ROLLBACK');
  assert.deepEqual(legacy(db),before);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'user_reminder%' ORDER BY name").all().map(r=>r.name),['user_reminder_inbox']);
 }finally{db.close();}
});
