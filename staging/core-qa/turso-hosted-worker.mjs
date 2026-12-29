// QA-only entrypoint; not imported into production.
import qa from '../../hosted-qa-worker.mjs';
import {makeCoreQaWorker} from './turso-runtime.mjs';
export default makeCoreQaWorker({fixture:qa.fetch});
