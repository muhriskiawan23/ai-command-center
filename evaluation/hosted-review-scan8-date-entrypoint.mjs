// Synthetic QA only. No public ingress, provider bindings, or production use.
import probe from './hosted-review-scan8-window.mjs';
import {REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';
import {createDateBoundScan8Probe} from './scan8-date-cron.mjs';
export default createDateBoundScan8Probe({probe,canonicalCron:REVIEW_SCHEDULER_CRON});
