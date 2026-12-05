// Offline evaluation entrypoint; no public endpoint or production dispatch.
import {withForgeDraftEvidenceReader} from '../src/github-oauth.js';
import {verifyForgeDraftEffect} from './core-forge-draft-effect.js';
export function verifyForgeDraftWithGitHub(user,env,admission,receipt,reviewedPaths){
 return withForgeDraftEvidenceReader(user,env,admission,receipt,reviewedPaths,verifyForgeDraftEffect);
}
