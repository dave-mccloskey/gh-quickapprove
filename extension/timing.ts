/** Default durations shared by the worker, settings, and content script. */
export const timing = {
  uiStallMs: 30_000,
  messageStallMs: 30_000,
  messageRequestMs: 45_000,
  diagnosticStorageMs: 1500,
  snapshotMs: 1500,
  notificationMs: 1500,
  metadataMs: 1500,
  apiRequestMs: 15_000,
  readBodyRetryMs: 1000,
  readBackoffMs: 250,
  optionsRequestMs: 10_000,
  reportUrlLifetimeMs: 30_000,
};
