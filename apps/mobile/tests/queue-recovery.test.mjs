import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_NON_NETWORK_ATTEMPTS,
  classifyFailure,
  classifyUploadStatus,
  isExhaustedNonNetworkAttempt,
  isUsableLocalMedia,
  shouldResetStaleMediaIds,
} from '../src/queue/recovery.ts';

test('classifyFailure treats network and 5xx/408/429 errors as transient', () => {
  assert.equal(classifyFailure(undefined, 'network_error'), 'transient');
  assert.equal(classifyFailure(500, null), 'transient');
  assert.equal(classifyFailure(503, 'service_unavailable'), 'transient');
  assert.equal(classifyFailure(408, null), 'transient');
  assert.equal(classifyFailure(429, 'rate_limited'), 'transient');
  assert.equal(classifyFailure(400, 'prompt_not_open'), 'transient');
  assert.equal(classifyFailure(undefined, 'device_token_missing'), 'transient');
});

test('classifyFailure classifies unhandled 4xx errors as rejected instead of looping forever', () => {
  assert.equal(classifyFailure(400, 'invalid_payload'), 'rejected');
  assert.equal(classifyFailure(404, 'media_not_found'), 'rejected');
  assert.equal(classifyFailure(404, 'study_not_found'), 'rejected');
  assert.equal(classifyFailure(404, null), 'rejected');
  assert.equal(classifyFailure(410, null), 'rejected');
  assert.equal(classifyFailure(413, 'payload_too_large'), 'rejected');
  assert.equal(classifyFailure(415, 'unsupported_media_type'), 'rejected');
  assert.equal(classifyFailure(422, 'validation_error'), 'rejected');
  assert.equal(classifyFailure(409, 'duplicate_entry'), 'rejected');
  assert.equal(classifyFailure(404, 'activity_not_found'), 'rejected');
  assert.equal(classifyFailure(404, 'prompt_not_found'), 'rejected');
});

test('classifyFailure keeps local_session for auth and missing local media', () => {
  assert.equal(classifyFailure(401, 'unauthorized'), 'local_session');
  assert.equal(classifyFailure(403, 'forbidden'), 'local_session');
  assert.equal(classifyFailure(undefined, 'media_missing'), 'local_session');
});

test('classifyUploadStatus separates transient presigned/network errors from permanent 4xx rejections', () => {
  assert.equal(classifyUploadStatus(500), 'transient');
  assert.equal(classifyUploadStatus(503), 'transient');
  assert.equal(classifyUploadStatus(408), 'transient');
  assert.equal(classifyUploadStatus(429), 'transient');
  assert.equal(classifyUploadStatus(403), 'transient');
  assert.equal(classifyUploadStatus(401), 'local_session');
  assert.equal(classifyUploadStatus(400), 'rejected');
  assert.equal(classifyUploadStatus(404), 'rejected');
  assert.equal(classifyUploadStatus(413), 'rejected');
  assert.equal(classifyUploadStatus(415), 'rejected');
});

test('isUsableLocalMedia rejects missing, empty, or zero-byte attachments', () => {
  assert.equal(isUsableLocalMedia('file:///entry/photo.jpg', 2048, true), true);
  assert.equal(isUsableLocalMedia('file:///entry/photo.jpg', 2048, false), false);
  assert.equal(isUsableLocalMedia('file:///entry/photo.jpg', 0, true), false);
  assert.equal(isUsableLocalMedia('file:///entry/photo.jpg', -1, true), false);
  assert.equal(isUsableLocalMedia('', 2048, true), false);
  assert.equal(isUsableLocalMedia('   ', 2048, true), false);
  assert.equal(isUsableLocalMedia(null, 2048, true), false);
});

test('isExhaustedNonNetworkAttempt caps non-network retries while leaving network retries uncapped', () => {
  assert.equal(
    isExhaustedNonNetworkAttempt('device_token_missing', MAX_NON_NETWORK_ATTEMPTS - 1),
    false,
  );
  assert.equal(
    isExhaustedNonNetworkAttempt('device_token_missing', MAX_NON_NETWORK_ATTEMPTS),
    true,
  );
  assert.equal(
    isExhaustedNonNetworkAttempt('unexpected', MAX_NON_NETWORK_ATTEMPTS),
    true,
  );
  assert.equal(
    isExhaustedNonNetworkAttempt('upload_http_403', MAX_NON_NETWORK_ATTEMPTS),
    true,
  );
  assert.equal(isExhaustedNonNetworkAttempt('network_error', 100), false);
});

test('shouldResetStaleMediaIds triggers once when cached mediaObjectId is rejected by server', () => {
  assert.equal(shouldResetStaleMediaIds(404, 'media_not_found', true, false), true);
  assert.equal(shouldResetStaleMediaIds(422, 'media_not_uploaded', true, false), true);
  assert.equal(shouldResetStaleMediaIds(404, 'media_not_found', true, true), false);
  assert.equal(shouldResetStaleMediaIds(404, 'media_not_found', false, false), false);
  assert.equal(shouldResetStaleMediaIds(500, 'media_not_found', true, false), false);
});
