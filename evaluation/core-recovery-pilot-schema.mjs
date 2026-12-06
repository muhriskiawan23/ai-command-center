// Offline isolated pilot rehearsal only. Not a remote migration or retention policy.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildRecoverySchemaRehearsal} from './core-recovery-schema-plan.mjs';

export function rehearseRecoveryPilotSchema(db){
 if(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys!==1)throw Error('pilot_foreign_keys_required');
 const outbox=readFileSync(new URL('core-task-outbox.sql',import.meta.url));
 if(createHash('sha1').update(`blob ${outbox.length}\0`).update(outbox).digest('hex')!=='f8c00a39cbfcc25e5db97952167bbf2ba5884f6d')throw Error('pilot_outbox_source_changed');
 const schema=buildRecoverySchemaRehearsal();
 db.exec('BEGIN IMMEDIATE');
 try{
  // Do not invent historical delivery receipts or budget classifications.
  if(db.prepare('SELECT 1 FROM core_task_journals LIMIT 1').get()||db.prepare('SELECT 1 FROM core_task_events LIMIT 1').get())throw Error('pilot_requires_empty_journals');
  db.exec(schema+'\n'+outbox.toString('utf8'));
  // Temporary conservative freeze: even a local settlement is not proof of
  // independently attested final billing. Do not use on real user accounts.
  db.exec(`CREATE TRIGGER core_pilot_reservation_delete_guard BEFORE DELETE ON core_task_budget_reservations
   BEGIN SELECT RAISE(ABORT,'pilot_reservation_retained'); END;
   CREATE TRIGGER core_pilot_reservation_insert_guard BEFORE INSERT ON core_task_budget_reservations
   WHEN EXISTS(SELECT 1 FROM core_task_budget_reservations r WHERE r.operation_key=NEW.operation_key OR r.receipt_marker=NEW.receipt_marker OR (r.user_id=NEW.user_id AND r.workspace_id=NEW.workspace_id AND r.task_id=NEW.task_id))
   BEGIN SELECT RAISE(ABORT,'pilot_reservation_retained'); END;
   CREATE TRIGGER core_pilot_reservation_update_guard BEFORE UPDATE ON core_task_budget_reservations
   BEGIN SELECT RAISE(ABORT,'pilot_reservation_retained'); END;`);
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('pilot_foreign_key_violation');
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}
