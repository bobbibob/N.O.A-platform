// Pure helpers for the channel queue: reason normalization and status reconciliation.
// The source JSON keeps the real reason in variant.message / variant.note, while variant.blocker is often empty.
// A variant that is 'blocked' but has a verified result on Drive must show as 'completed' (nothing is recreated or deleted).

export const REASON_KEYS = ['message', 'note'];

// The reason a user should see: an explicit blocker wins, otherwise the note left by the worker.
// Only a blocked item has a reason to show; a finished or queued one has nothing to explain.
export function normalizeReason(source = {}, { status } = {}) {
  const explicit = typeof source.blocker === 'string' ? source.blocker.trim() : '';
  if (explicit) return explicit;
  const state = status ?? source.status;
  if (state && state !== 'blocked') return null;
  for (const key of REASON_KEYS) {
    const value = typeof source[key] === 'string' ? source[key].trim() : '';
    if (value) return value;
  }
  return null;
}

// A confirmed file on Drive (result_file_id + verified checks) means the work is done, whatever the stale status says.
export function isVerifiedResult(variant = {}) {
  const checks = variant.checks || {};
  return Boolean(variant.result_file_id) && checks.files_verified === true && checks.drive_verified === true;
}

export function reconcileStatus(variant = {}) {
  if (variant.status === 'blocked' && isVerifiedResult(variant)) return 'completed';
  return variant.status;
}
