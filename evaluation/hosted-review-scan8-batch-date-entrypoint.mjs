// Synthetic QA only. The profile is fixed in source, never read from event or env.
import {createBoundedScan8Probe} from './hosted-review-scan8-window.mjs';
import {REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';
import {createDateBoundScan8Probe} from './scan8-date-cron.mjs';
export default createDateBoundScan8Probe({probe:createBoundedScan8Probe({profile:'review-single-scan8-batch-experiment'}),canonicalCron:REVIEW_SCHEDULER_CRON});
