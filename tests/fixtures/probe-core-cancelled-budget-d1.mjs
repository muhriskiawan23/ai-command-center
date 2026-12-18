// Invoke explicitly with a local Wrangler module path. All databases are ephemeral.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseCancelledD1Reservation} from '../../evaluation/core-d1-cancelled-budget-recovery.js';
import {createD1OpenAIDispatchReceipts} from '../../evaluation/core-d1-openai-dispatch.js';
import {createOpenAIResponseEvidence} from '../../evaluation/core-openai-response-evidence.js';
import {createD1OpenAIReservedStart} from '../../evaluation/core-d1-openai-start.js';
import {createTaskBudgetPricing} from '../../evaluation/core-task-budget-pricing.js';
import {createCoreRegistry} from '../../src/core/registry.js';
import {createConfiguredTaskModelInspector} from '../../src/core/task-model-config.js';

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

test('cancellation budget recovery and provider acceptance in isolated workerd D1', async t => {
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
    'evaluation/core-task-outbox.sql',
    'evaluation/core-task-budget-reservation.sql',
    'evaluation/core-local-openai-dispatch.sql'
  ].map(file => readFile(new URL(file, root), 'utf8')));
  const tables = unstable_splitSqlQuery(['CREATE TABLE users(id TEXT PRIMARY KEY);', ...schemas].join('\n'));
  await db.batch(tables.map(sql => db.prepare(sql)));

  async function seed(number, type = 'cancel_requested', priorEvents = [], dispatch = null) {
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
    const runId = 'run:' + taskId;
    if (type === 'start') Object.assign(event, {stepId: 's1', runId, admissionRef: operation});
    const events = type === 'pending' ? priorEvents : [...priorEvents, event];
    const pricingDigest = type === 'pending' ? createTaskBudgetPricing({
      rateVersion: 'fixture-v1', rates: [1000000n, 1000000n]
    }).digest(binding) : 'f'.repeat(64);
    const addUsage = (key, amount, on = day) => db.prepare(`INSERT INTO daily_usage VALUES(?,?,?,1)
      ON CONFLICT(day,subject) DO UPDATE SET units=units+excluded.units`).bind(on, key, amount);
    await db.batch([
      db.prepare('INSERT INTO users VALUES(?)').bind(user),
      db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,1)').bind(workspaceId, user, workspaceId),
      db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,1)').bind(taskId, user, workspaceId, 'request-' + taskId),
      db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').bind(...keys, JSON.stringify(steps), events.length),
      ...events.map((entry, index) => db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)')
        .bind(...keys, index + 1, 'event-' + taskId + '-' + index, JSON.stringify({taskId, expectedRevision: index, ...entry}))),
      db.prepare('INSERT INTO core_task_budget_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(
        ...keys, 's1', reservedRevision, operation, binding, day, 'openai', model, units, marker, 'fixture-v1', pricingDigest),
      ...(dispatch ? [db.prepare(`INSERT INTO core_local_openai_dispatches
        (operation_key,run_id,binding_digest,pricing_digest,model_id,project_ref,correlation,input_bound,output_bound)
        VALUES (?,?,?,?,?,?,?,?,?)`).bind(operation, runId, binding, 'f'.repeat(64), model, dispatch.projectRef, dispatch.correlation, 7, 3)] : []),
      ...[global, pool, account, marker].map(key => addUsage(key, units)),
      addUsage(account, 7, '2026-12-05')
    ]);
    return {keys, operation, binding, marker, account, runId, model, pricingDigest, session: {id: user},
      target: {workspaceId, taskId, expectedRevision: events.length}};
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
        // Read snapshot, inspect commercial schema, then inject immediately before the write batch.
        if (batches === 3) {
          await db.prepare('UPDATE core_task_events SET event_id=? WHERE user_id=? AND workspace_id=? AND task_id=?')
            .bind('changed-event-id', ...fixture.keys).run();
        }
        return db.batch(statements);
      }
    };
    await assert.rejects(release(fixture, interleaved), /cancellation_release_unavailable/);
    assert.equal(batches, 3);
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
        if (++batches === 3) {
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
        // Only lose the response after the release transaction has committed.
        if (++batches === 3) throw Error('synthetic lost batch response');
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

  const projectRef = 'proj_synthetic';
  const receipts = (binding = db) => createD1OpenAIDispatchReceipts(binding, {projectRef});
  async function admitted(number) {
    const correlation = hash(['synthetic', number]);
    const fixture = await seed(number, 'start', [], {projectRef, correlation});
    const {workspaceId, taskId} = fixture.target;
    const target = {workspaceId, taskId, operationKey: fixture.operation, runId: fixture.runId};
    const binding = {...target, stepId: 's1', modelId: fixture.model, bindingDigest: fixture.binding,
      pricingDigest: 'f'.repeat(64), userId: fixture.session.id};
    const observation = {projectRef, object: 'response', id: 'resp_' + number, model: fixture.model, correlation};
    return {...fixture, target, binding, observation};
  }
  const accept = (fixture, service = receipts(), observation = fixture.observation) =>
    service.recordAcceptance(fixture.session, fixture.target, observation);

  await t.test('lost acceptance acknowledgement permits an exact replay and never changes counters', async () => {
    const fixture = await admitted(8);
    const service = receipts();
    const before = await snapshot();
    assert.equal((await service.inspect(fixture.session, fixture.target)).status, 'acceptance_unknown');
    assert.equal(await service.readDispatchReceipt(fixture.binding), null);
    const dropped = receipts({
      prepare: db.prepare.bind(db),
      async batch(statements) {
        await db.batch(statements);
        throw Error('synthetic lost acceptance acknowledgement');
      }
    });
    await assert.rejects(accept(fixture, dropped), /lost acceptance acknowledgement/);
    const result = {status: 'acceptance_recorded', authorization: 'not_granted'};
    assert.deepEqual(await Promise.all([accept(fixture), accept(fixture)]), [result, result]);
    assert.equal((await service.readDispatchReceipt(fixture.binding)).responseId, fixture.observation.id);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('acceptance is scoped, checks correlation and cannot claim a response already bound to another run', async () => {
    const one = await admitted(9);
    const two = await admitted(10);
    const service = receipts();
    await assert.rejects(service.recordAcceptance(two.session, one.target, one.observation), /dispatch_intent_unavailable/);
    await assert.rejects(accept(one, service, {...one.observation, correlation: two.observation.correlation}),
      /dispatch_acceptance_unverified/);
    await accept(one);
    await assert.rejects(accept(one, service, {...one.observation, id: 'resp_conflict'}), /dispatch_acceptance_conflict/);
    await assert.rejects(accept(two, service, {...two.observation, id: one.observation.id}), /UNIQUE constraint failed/);
    assert.equal(await service.readDispatchReceipt({...one.binding, pricingDigest: 'e'.repeat(64)}), null);
    assert.equal((await service.inspect(two.session, two.target)).status, 'acceptance_unknown');
  });

  await t.test('a missing admission event fails closed even when the dispatch row exists', async () => {
    const fixture = await admitted(11);
    await db.prepare('DELETE FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=?')
      .bind(...fixture.keys).run();
    await assert.rejects(accept(fixture), /dispatch_intent_unavailable/);
    assert.equal(await receipts().readDispatchReceipt(fixture.binding), null);
  });

  await t.test('write failure leaves the dispatch unresolved and retry can record the trusted observation', async () => {
    const fixture = await admitted(12);
    const service = receipts();
    await db.prepare(`CREATE TRIGGER reject_acceptance BEFORE UPDATE ON core_local_openai_dispatches
      BEGIN SELECT RAISE(ABORT,'synthetic acceptance failure'); END`).run();
    await assert.rejects(accept(fixture), /synthetic acceptance failure/);
    assert.equal((await service.inspect(fixture.session, fixture.target)).status, 'acceptance_unknown');
    await db.prepare('DROP TRIGGER reject_acceptance').run();
    assert.equal((await accept(fixture)).status, 'acceptance_recorded');
  });

  await t.test('late acceptance composes with provider evidence after stopping and uncertainty', async () => {
    const fixture = await admitted(13);
    const {taskId, runId} = fixture.target;
    await db.batch([
      db.prepare('INSERT INTO core_task_events VALUES(?,?,?,2,?,?)').bind(...fixture.keys, 'cancel', JSON.stringify(
        {taskId, expectedRevision: 1, type: 'cancel_requested'})),
      db.prepare('INSERT INTO core_task_events VALUES(?,?,?,3,?,?)').bind(...fixture.keys, 'finish', JSON.stringify(
        {taskId, expectedRevision: 2, type: 'finish', stepId: 's1', runId, outcome: 'uncertain', receiptRef: 'synthetic-proof'})),
      db.prepare('UPDATE core_task_journals SET revision=3 WHERE user_id=? AND workspace_id=? AND task_id=?').bind(...fixture.keys)
    ]);
    assert.equal((await accept(fixture)).status, 'acceptance_recorded');
    const evaluation = createOpenAIResponseEvidence({projectRef, readDispatchReceipt: receipts().readDispatchReceipt,
      readResponse: async ({responseId}) => ({id: responseId, object: 'response', model: fixture.model, status: 'cancelled',
        metadata: {bor_dispatch_correlation: fixture.observation.correlation}, usage: null})});
    const {userId, workspaceId} = fixture.binding;
    assert.deepEqual(await evaluation.inspect({...fixture.binding, scope: {userId, workspaceId, taskId}}),
      {status: 'terminal_usage_unverified', providerStatus: 'cancelled', authorization: 'not_granted'});
  });

  await t.test('a definitive finish blocks a first acceptance record', async () => {
    const fixture = await admitted(14);
    const {taskId, runId} = fixture.target;
    await db.batch([
      db.prepare('INSERT INTO core_task_events VALUES(?,?,?,2,?,?)').bind(...fixture.keys, 'finish', JSON.stringify(
        {taskId, expectedRevision: 1, type: 'finish', stepId: 's1', runId, outcome: 'succeeded', receiptRef: 'synthetic-proof'})),
      db.prepare('UPDATE core_task_journals SET revision=2 WHERE user_id=? AND workspace_id=? AND task_id=?').bind(...fixture.keys)
    ]);
    await assert.rejects(accept(fixture), /dispatch_intent_unavailable/);
    assert.equal(await receipts().readDispatchReceipt(fixture.binding), null);
  });

  await t.test('inconsistent journal head blocks acceptance and receipt readback without touching budget', async () => {
    const fixture = await admitted(19);
    const service = receipts();
    const before = await snapshot();
    const setHead = revision => db.prepare('UPDATE core_task_journals SET revision=? WHERE user_id=? AND workspace_id=? AND task_id=?')
      .bind(revision, ...fixture.keys).run();
    await setHead(2);
    assert.equal((await service.inspect(fixture.session, fixture.target)).status, 'dispatch_intent_unavailable');
    await assert.rejects(accept(fixture), /dispatch_intent_unavailable/);
    assert.equal(await service.readDispatchReceipt(fixture.binding), null);
    await setHead(1);
    assert.equal((await service.inspect(fixture.session, fixture.target)).status, 'acceptance_unknown');
    assert.equal((await accept(fixture)).status, 'acceptance_recorded');
    await setHead(2);
    assert.equal(await service.readDispatchReceipt(fixture.binding), null);
    await assert.rejects(accept(fixture), /dispatch_intent_unavailable/);
    assert.deepEqual(await snapshot(), before);
    await setHead(1);
    assert.equal((await service.readDispatchReceipt(fixture.binding)).responseId, fixture.observation.id);
  });

  function starter(fixture, binding = db, {allowedPermissions = [action], ...overrides} = {}) {
    const {target} = fixture;
    const now = Date.parse(day + 'T12:00:00Z');
    const registry = createCoreRegistry([{key: action, permission: action, effect: 'read', dataClass: 'private',
      inputSchemaId: 'in', outputSchemaId: 'out', maxCostMicroUsd: 20}]);
    const inspector = createConfiguredTaskModelInspector({policies: [
      {action, profile: 'research_synthesis', minQuality: 80, allowAlternative: false}
    ]});
    const policy = {
      channel: 'api', deadlineAt: now + 1000, maxCostMicroUsd: 20, maxSteps: 1, allowedPermissions,
      remainingMicroUsd: 20, candidates: [{id: fixture.model, provider: 'openai', entitlementVerified: true,
        policyAllowed: true, available: true, verifiedCapabilities: ['text'], qualityCapability: 'research_synthesis',
        quality: 90, evidenceExpiresAt: now + 1000, allInCostMicroUsd: 10, estimatedLatencyMs: 10}]
    };
    const service = createD1OpenAIReservedStart(binding, {
      projectRef, usageSalt, registry, inspector, modelId: fixture.model, rateVersion: 'fixture-v1',
      rates: [1000000n, 1000000n], inputBound: 7, outputBound: 3, clock: () => now, counterCaps: [1000, 1000, 1000],
      readPolicyInputs: () => policy, ...overrides
    });
    return () => service.record(fixture.session, {...target, stepId: 's1', requestId: 'request-' + target.taskId});
  }
  const headFor = fixture => db.prepare('SELECT revision FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?')
    .bind(...fixture.keys).first('revision');
  const dispatchFor = fixture => db.prepare('SELECT run_id FROM core_local_openai_dispatches WHERE operation_key=?')
    .bind(fixture.operation).first('run_id');

  await t.test('atomic D1 start creates an intent once and composes with acceptance', async () => {
    const fixture = await seed(15, 'pending');
    const before = await snapshot();
    const race = await Promise.allSettled([starter(fixture)(), starter(fixture)()]);
    const [started] = race.filter(item => item.status === 'fulfilled');
    assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(started.value.authorization, 'not_granted');
    assert.equal(await headFor(fixture), 1);
    assert.equal(await dispatchFor(fixture), started.value.runId);
    const target = {...fixture.target, runId: started.value.runId, operationKey: fixture.operation};
    assert.equal((await receipts().inspect(fixture.session, target)).status, 'acceptance_unknown');
    assert.equal((await receipts().recordAcceptance(fixture.session, target, {
      projectRef, id: 'resp_started_15', object: 'response', model: fixture.model, correlation: started.value.dispatchCorrelation
    })).status, 'acceptance_recorded');
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('a cancellation racing the guarded start wins without recording a dispatch intent', async () => {
    const fixture = await seed(16, 'pending');
    let batches = 0;
    const interleaved = {
      prepare: db.prepare.bind(db),
      async batch(statements) {
        if (++batches === 2) {
          await db.batch([
            db.prepare('INSERT INTO core_task_events VALUES(?,?,?,1,?,?)').bind(...fixture.keys, 'cancel-before-start',
              JSON.stringify({taskId: fixture.target.taskId, expectedRevision: 0, type: 'cancel_requested'})),
            db.prepare('UPDATE core_task_journals SET revision=1 WHERE user_id=? AND workspace_id=? AND task_id=?').bind(...fixture.keys)
          ]);
        }
        return db.batch(statements);
      }
    };
    await assert.rejects(starter(fixture, interleaved)(), /reserved_start_unavailable/);
    assert.equal(await dispatchFor(fixture), null);
    assert.equal((await release({...fixture, target: {...fixture.target, expectedRevision: 1}})).budget, 'released');
  });

  await t.test('a failed intent insert rolls back start, outbox and journal head', async () => {
    const fixture = await seed(17, 'pending');
    const before = await snapshot();
    await db.prepare(`CREATE TRIGGER reject_intent BEFORE INSERT ON core_local_openai_dispatches
      BEGIN SELECT RAISE(ABORT,'synthetic intent failure'); END`).run();
    await assert.rejects(starter(fixture)(), /synthetic intent failure/);
    assert.equal(await headFor(fixture), 0);
    assert.equal(await dispatchFor(fixture), null);
    for (const table of ['core_task_events', 'core_task_outbox']) {
      const count = await db.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id=? AND workspace_id=? AND task_id=?`)
        .bind(...fixture.keys).first('n');
      assert.equal(count, 0);
    }
    assert.deepEqual(await snapshot(), before);
    await db.prepare('DROP TRIGGER reject_intent').run();
    await db.prepare(`CREATE TRIGGER ignore_intent BEFORE INSERT ON core_local_openai_dispatches
      BEGIN SELECT RAISE(IGNORE); END`).run();
    await assert.rejects(starter(fixture)(), /malformed JSON/);
    assert.equal(await headFor(fixture), 0);
    assert.equal(await dispatchFor(fixture), null);
    await db.prepare('DROP TRIGGER ignore_intent').run();
    assert.equal((await starter(fixture)()).status, 'start_recorded');
  });

  await t.test('pricing, policy, and reservation counter checks fail closed', async () => {
    const fixture = await seed(18, 'pending');
    await assert.rejects(starter(fixture, db, {outputBound: 4})(), /reserved_start_bounds_unavailable/);
    await assert.rejects(starter(fixture, db, {allowedPermissions: []})(), /reserved_start_policy_rejected/);
    await db.prepare('UPDATE daily_usage SET units=0 WHERE day=? AND subject=?').bind(day, fixture.account).run();
    await assert.rejects(starter(fixture)(), /reserved_start_unavailable/);
    assert.equal(await headFor(fixture), 0);
    assert.equal(await dispatchFor(fixture), null);
  });
});
