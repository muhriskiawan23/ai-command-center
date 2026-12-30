import {createLibraryStorage} from './doku-library-storage.js';
import {createLibraryLockCoordinator} from './doku-library-lock-coordinator.js';
import {createLibraryObjectFence} from './doku-library-object-fence.js';
import {createLibraryService} from './doku-library-service.js';
import {createLibraryRecovery} from './doku-library-recovery.js';
export function createLibraryRuntime({db,bucket,enabled=false,storageAttested=false,clock=Date.now}={}){
 if(enabled!==true||storageAttested!==true||!db||!bucket)throw Error('library runtime unavailable');
 const storage=createLibraryStorage({bucket,enabled:true,storageAttested:true});
 const coordinator=createLibraryLockCoordinator({db,enabled:true,storageAttested:true,clock});
 const withExclusiveObject=createLibraryObjectFence({coordinator,enabled:true,attested:true});
 const service=createLibraryService({db,storage,withExclusiveObject,enabled:true,clock});
 // Recovery intentionally cannot bypass retained locks from ambiguous operations.
 const recover=createLibraryRecovery({db,storage,withExclusiveObject,enabled:true,clock});
 return Object.freeze({service,recover});
}
