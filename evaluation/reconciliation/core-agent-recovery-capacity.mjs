// QA-only hard row ceilings. Install after fencedQueueSql on a fresh fixture.
// No deletion, compaction or production retention authority. OFFSET work is
// bounded by the configured QA ceiling; production needs indexed accounting.
export function recoveryCapacitySql({maxSweeps=100,maxObservations=1000}={}){
 for(const n of [maxSweeps,maxObservations])if(!Number.isSafeInteger(n)||n<1||n>10000)throw Error('invalid_qa_capacity');
 return `CREATE TRIGGER core_agent_sweep_capacity BEFORE INSERT ON core_agent_recovery_sweeps
 WHEN NOT EXISTS(SELECT 1 FROM core_agent_recovery_sweeps WHERE epoch=NEW.epoch)
 AND EXISTS(SELECT 1 FROM core_agent_recovery_sweeps LIMIT 1 OFFSET ${maxSweeps-1})
 BEGIN SELECT RAISE(ABORT,'recovery sweep capacity'); END;
 CREATE TRIGGER core_agent_observation_capacity BEFORE INSERT ON core_agent_recovery_epoch_observations
 WHEN NOT EXISTS(SELECT 1 FROM core_agent_recovery_epoch_observations WHERE epoch=NEW.epoch AND operation_key=NEW.operation_key)
 AND EXISTS(SELECT 1 FROM core_agent_recovery_epoch_observations LIMIT 1 OFFSET ${maxObservations-1})
 BEGIN SELECT RAISE(ABORT,'recovery observation capacity'); END;`;
}
