// Invoke explicitly with a local Wrangler module path. All databases are ephemeral.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseCancelledD1Reservation} from '../../evaluation/core-d1-cancelled-budget-recovery.js';

const wranglerPath = process.argv[2];
if (!wranglerPath) throw Error('Pass the path to the installed Wrangler module');
const {getPlatformProxy, unstable_splitSqlQuery} = await import(pathToFileURL(resolve(wranglerPath)));
const root = new URL('../../', import.meta.url);
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const global = 'provider:openai:backup:text:global:micro-usd';
const pool = global + ':pool:user';
const usageSalt = 'synthetic-d1-proof';
const action = 'research.synthesize';
const steps = [{id: 's1', capability: 'research', action, dependsOn: []}];
const day = '2026-12-04';

test('pre-start budget recovery in an isolated workerd D1 database', async t => {
  const workdir = await mkdtemp(join(tmpdir(), 'bor-d1-recovery-'));
  t.after(() => rm(workdir, {recursive: true, force: true}));
  const configPath = join(workdir, 'wrangler.json');
  await writeFile(configPath, JSON.stringify({
    name: 'bor-core-budget-recovery-local',
    compatibility_date: '2026-11-23',
    d1_databases: [{binding: 'DB', database_name: 'bor-core-budget-recovery-local', database_id: randomUUID()}]
  }));
  const proxy = await getPlatformProxy({configPath, persist: false, remoteBindings: false, envFiles: []});
  t.after(async () => { await proxy.dispose(); });
  const {DB: db} = proxy.env;
  const schemas = await Promise.all([
    'migrations/0002_daily_usage.sql',
    'evaluation/core-workspace-schema.sql',
    'evaluation/core-task-journal.sql',
    'evaluation/core-task-budget-reservation.sql'
  ].map(file => readFile(new URL(file, root), 'utf8')));
  const tables = unstable_splitSqlQuery(['CREATE TABLE users(id TEXT PRIMARY KEY);', ...schemas].join('\n'));
  await db.batch(tables.map(sql => db.prepare(sql)));

  async function seed(number, type = 'cancel_requested', priorEvents = []) {
    const user = 'user' + number, workspaceId = 'w' + number, taskId = 't' + number;
    const keys = [user, workspaceId, taskId], units = 10, model = 'synthetic-luna';
    const reservedRevision = priorEvents.length;
    const operation = 'task-budget:' + hash(['core-budget-operation-v1', ...keys, 's1', reservedRevision]);
    const binding = hash(['core-budget-intent-v1', operation, action, day, 'openai', model, units]);
    const account = pool + ':account:' + hash([day, 'user:' + user, usageSalt]);
    const nonce = randomUUID();
    const marker = global + ':receipt:v2:' + nonce + ':' +
      hash(['provider-reservation-v2', day, [global, pool, account], units, nonce]);
    const event = {type};
    if (type === 'start') Object.assign(event, {stepId: 's1', runId: 'run:' + taskId, admissionRef: operation});
    const addUsage = (key, amount, on = day) => db.prepare(`INSERT INTO daily_usage VALUES(?,?,?,1)
      ON CONFLICT(day,subject) DO UPDATE SET units=units+excluded.units`).bind(on, key, amount);
    await db.batch([
      db.prepare('INSERT INTO users VALUES(?)').bind(user),
      db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,1)').bind(workspaceId, user, workspaceId),
      db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').bind(taskId, user, workspaceId, 'request-' + taskId),
      db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').bind(...keys, JSON.stringify(steps), reservedRevision + 1),
      ...[...priorEvents, event].map((entry, index) => db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)')
        .bind(...keys, index + 1, 'event-' + taskId + '-' + index, JSON.stringify({taskId, expectedRevision: index, ...entry}))),
      db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(
        ...keys, 's1', reservedRevision, operation, binding, day, 'openai', model, units, marker, 'fixture-v1', 'f'.repeat(64)),
      ...[global, pool, account, marker].map(key => addUsage(key, units)),
      addUsage(account, 7, '2026-12-05')
    ]);
    return {keys, operation, binding, marker, account, session: {id: user},
      target: {workspaceId, taskId, expectedRevision: reservedRevision + 1}};
  }

  const release = (fixture, binding = db) =>
    releaseCancelledD1Reservation(binding, fixture.session, fixture.target, {usageSalt});
  const snapshot = async () => (await db.prepare('SELECT * FROM daily_usage ORDER BY day,subject').all()).results;
  const proof = fixture => db.prepare('SELECT * FROM core_task_budget_cancellation_releases WHERE operation_key=?')
    .bind(fixture.operation).first();

  await t.test('releases once despite simultaneous retries and preserves the next day', async () => {
    const fixture = await seed(1);
    const before = await snapshot();
    const [first, replay] = await Promise.all([release(fixture), release(fixture)]);
    assert.deepEqual(first, replay);
    assert.deepEqual(first, {taskId: 't1', revision: 1, status: 'cancelled_reservation_released', budget: 'released', authorization: 'not_granted'});
    const after = await snapshot();
    assert.deepEqual(after.map(row => row.units), before.map(row => row.day === day ? row.units - 10 : row.units));
    assert.equal((await proof(fixture)).cancellation_revision, 1);
    assert.equal((await proof(fixture)).evidence_digest, hash(['core-budget-cancel-before-start-v1',
      fixture.operation, fixture.binding, 'f'.repeat(64), fixture.marker, 1, 'event-t1-0']));
    assert.deepEqual(await release(fixture), first);
    assert.deepEqual(await snapshot(), after);
  });

  await t.test('foreign scope and admitted tasks cannot release', async () => {
    const fixture = await seed(2, 'start');
    const before = await snapshot();
    await assert.rejects(release({...fixture, session: {id: 'another-user'}}), /journal_not_found/);
    await assert.rejects(release(fixture), /cancellation_release_unavailable/);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await proof(fixture), null);
  });

  await t.test('history change after reading proof guards out the entire write batch', async () => {
    const fixture = await seed(3);
    const before = await snapshot();
    let batches = 0;
    const interleaved = {
      prepare: db.prepare.bind(db),
      async batch(statements) {
        batches++;
        if (batches === 2) {
          await db.prepare('UPDATE core_task_events SET event_id=? WHERE user_id=? AND workspace_id=? AND task_id=?')
            .bind('changed-event-id', ...fixture.keys).run();
        }
        return db.batch(statements);
      }
    };
    await assert.rejects(release(fixture, interleaved), /cancellation_release_unavailable/);
    assert.equal(batches, 2);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await proof(fixture), null);
  });

  await t.test('missing counter causes a no-op and never creates release proof', async () => {
    const fixture = await seed(4);
    await db.prepare('DELETE FROM daily_usage WHERE day=? AND subject=?').bind(day, fixture.account).run();
    const before = await snapshot();
    await assert.rejects(release(fixture), /cancellation_release_unavailable/);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await proof(fixture), null);
  });

  await t.test('proof insertion failure and partial counter update roll back all writes', async () => {
    const fixture = await seed(5);
    const before = await snapshot();
    await db.prepare(`CREATE TRIGGER reject_release BEFORE INSERT ON core_task_budget_cancellation_releases
      BEGIN SELECT RAISE(ABORT,'synthetic release failure'); END`).run();
    await assert.rejects(release(fixture), /synthetic release failure/);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await proof(fixture), null);
    await db.prepare('DROP TRIGGER reject_release').run();

    await db.prepare(`CREATE TRIGGER ignore_counter BEFORE UPDATE ON daily_usage
      WHEN OLD.subject='${fixture.account}' BEGIN SELECT RAISE(IGNORE); END`).run();
    await assert.rejects(release(fixture), /NOT NULL constraint failed/);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await proof(fixture), null);
    await db.prepare('DROP TRIGGER ignore_counter').run();
    assert.equal((await release(fixture)).budget, 'released');
  });

  await t.test('replay verifies earlier events as well as the final cancellation', async () => {
    const fixture = await seed(6, 'cancel_requested', [
      {type: 'wait_for_approval', stepId: 's1'},
      {type: 'approval_observed', stepId: 's1', approvalRef: 'approval1'}
    ]);
    const first = await release(fixture);
    assert.equal(first.revision, 3);
    assert.equal((await proof(fixture)).cancellation_revision, 3);
    const before = await snapshot();
    let batches = 0;
    const interleaved = {
      prepare: db.prepare.bind(db),
      async batch(statements) {
        if (++batches === 2) {
          await db.prepare('UPDATE core_task_events SET event_id=? WHERE user_id=? AND workspace_id=? AND task_id=? AND revision=1')
            .bind('changed-earlier-event', ...fixture.keys).run();
        }
        return db.batch(statements);
      }
    };
    await assert.rejects(release(fixture, interleaved), /cancellation_release_unavailable/);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('retry after a committed batch loses its response does not release twice', async () => {
    const fixture = await seed(7);
    let batches = 0;
    const lostResponse = {
      prepare: db.prepare.bind(db),
      async batch(statements) {
        const result = await db.batch(statements);
        if (++batches === 2) throw Error('synthetic lost batch response');
        return result;
      }
    };
    await assert.rejects(release(fixture, lostResponse), /synthetic lost batch response/);
    const saved = await proof(fixture);
    assert.ok(saved);
    const after = await snapshot();
    assert.equal((await release(fixture)).budget, 'released');
    assert.deepEqual(await proof(fixture), saved);
    assert.deepEqual(await snapshot(), after);
  });
});
