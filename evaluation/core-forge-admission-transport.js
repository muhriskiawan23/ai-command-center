import {createPrivateForgeAdmissionReceiver} from '../src/core/forge-admission-transport.js';
import {createCoreForgeAdmissionVerifier} from './core-forge-lab-admission.js';

export {createPrivateForgeAdmissionClient,createPrivateForgeAdmissionReceiver} from '../src/core/forge-admission-transport.js';

export function createPrivateCoreForgeAdmissionService(db, dependencies) {
  const verifyAdmission = createCoreForgeAdmissionVerifier(db, dependencies);
  return Object.freeze({ fetch: createPrivateForgeAdmissionReceiver(verifyAdmission) });
}
