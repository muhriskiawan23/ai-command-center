import test from 'node:test';
import assert from 'node:assert/strict';
import {saveImageToLibrary} from '../src/image-jobs.js';

const row = {id: 'abcdef1234', user_id: '123456789', output_format: 'png'};

test('image auto-save does nothing while Library is off', async () => {
  await saveImageToLibrary({}, row, new Uint8Array([1]));
});

test('a Library failure never fails the image job', async () => {
  const env = {BOR_LIBRARY_ENABLED: 'true', BOR_LIBRARY_BUCKET: {},
    DB: {prepare() { throw new Error('down'); }}};
  await saveImageToLibrary(env, row, new Uint8Array([1]));
});
