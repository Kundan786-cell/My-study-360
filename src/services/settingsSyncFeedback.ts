import { DailyPlanRemovedLimitError, SUBCOLLECTIONS } from './firebaseSyncCore';

export type ForceCloudSyncAbortedReason = 'not_ready' | 'session_inactive';

export type ForceCloudSyncResult =
  | { status: 'synced' }
  | { status: 'pending' }
  | { status: 'error'; error: string }
  | { status: 'aborted'; reason?: ForceCloudSyncAbortedReason };

export type FeedbackTone = 'success' | 'info' | 'warning' | 'error';

export interface ManualSyncFeedbackState {
  kind: 'success' | 'pending' | 'error' | 'aborted';
  tone: FeedbackTone;
  message: string;
}

export interface RedactedFirestoreErrorInfo {
  error: string;
  code?: string;
  category:
    | 'offline'
    | 'permission'
    | 'unauthenticated'
    | 'timeout_or_quota'
    | 'marker_limit'
    | 'error';
  operationType: string;
  path: string | null;
  authenticated: boolean;
}

const DEFAULT_SYNC_ERROR_MESSAGE =
  'Cloud sync failed. Changes are saved locally and will retry automatically.';

const DEFAULT_DELETION_ERROR_MESSAGE =
  'Account deletion failed. Existing data was preserved. Please try again.';

const SAFE_DAILY_PLAN_LIMIT_FALLBACK =
  'A daily plan exceeds the 1000-item Firestore removed-task marker limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.';

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const STACK_TRACE_PATTERN = /(?:^|\r?\n)\s*at\s+\S+/;

const PHONE_LIKE_PATTERN =
  /(?!\d{4}-\d{2}-\d{2})\b(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/;

const TOKEN_OR_CREDENTIAL_PATTERN =
  /\b(?:eyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}|(?:ya29|ghp|gho|ghu|ghs|xoxb|xoxp|sk_live|sk_test|AIza)[a-zA-Z0-9_.-]{8,}|Bearer\s+\S+|(?:uid|userId|token|secret|password|credential)\s*[:=]\s*\S+)\b/i;

const POSIX_OR_WINDOWS_PATH_PATTERN =
  /(?:^|[\s(])(?:\/[a-zA-Z0-9._-]+){2,}|[A-Za-z]:\\[^\s]+/;

const INTERNAL_OR_SENSITIVE_PATTERN =
  /\b(authinfo|operationtype|providerinfo|emailverified|isanonymous|tenantid|access_token|id_token|refresh_token|client_secret|apikey|authorization|bearer)\b|(?:users|src|node_modules)\/[^\s]+|\.(ts|tsx|js|jsx|mjs|cjs)(?::\d+)?\b|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;

const EMBEDDED_JSON_OBJECT_PATTERN = /\{[\s\S]*?"[a-zA-Z0-9_]+"[\s\S]*?:/;

const DAILY_PLAN_LIMIT_MESSAGE_PATTERN =
  /^Daily plan "([^"]*)" has (\d+) removed task markers, exceeding the (\d+)-item Firestore array limit\./;

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const MAX_DIAGNOSTIC_CODE_LENGTH = 48;

const KNOWN_FIRESTORE_SUBCOLLECTIONS: ReadonlySet<string> = new Set(SUBCOLLECTIONS);

const ALLOWED_FIRESTORE_OPERATION_TYPES: ReadonlySet<string> = new Set([
  'create',
  'update',
  'delete',
  'list',
  'get',
  'write',
]);

const FIRESTORE_BASE_CODES = [
  'cancelled',
  'unknown',
  'invalid-argument',
  'deadline-exceeded',
  'not-found',
  'already-exists',
  'permission-denied',
  'resource-exhausted',
  'failed-precondition',
  'aborted',
  'out-of-range',
  'unimplemented',
  'internal',
  'unavailable',
  'data-loss',
  'unauthenticated',
] as const;

const ALLOWED_DIAGNOSTIC_ERROR_CODES: ReadonlySet<string> = new Set([
  ...FIRESTORE_BASE_CODES,
  ...FIRESTORE_BASE_CODES.map((c) => `firestore/${c}`),
  'too-many-requests',
  'internal-error',
  'requires-recent-login',
  'auth/requires-recent-login',
  'auth/too-many-requests',
  'auth/network-request-failed',
  'auth/internal-error',
  'auth/user-token-expired',
  'auth/invalid-user-token',
  'auth/user-disabled',
]);

export function sanitizeDiagnosticCode(code: unknown): string | undefined {
  if (typeof code !== 'string') return undefined;
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > MAX_DIAGNOSTIC_CODE_LENGTH) return undefined;
  if (!ALLOWED_DIAGNOSTIC_ERROR_CODES.has(trimmed)) return undefined;
  return trimmed;
}

export function sanitizeDiagnosticOperationType(operationType: unknown): string {
  if (typeof operationType !== 'string') return 'unknown';
  const trimmed = operationType.trim();
  return ALLOWED_FIRESTORE_OPERATION_TYPES.has(trimmed) ? trimmed : 'unknown';
}

function extractRawErrorMessageAndCode(err: unknown): { raw: string; code: string } {
  let code = '';
  let raw = '';

  if (typeof err === 'object' && err !== null) {
    if ('code' in err && typeof (err as { code?: unknown }).code === 'string') {
      code = (err as { code: string }).code;
    }
    if ('message' in err && typeof (err as { message?: unknown }).message === 'string') {
      raw = (err as { message: string }).message;
    }
  } else if (typeof err === 'string') {
    raw = err;
  }

  if (err instanceof Error) {
    raw = err.message;
  }

  return { raw: raw.trim(), code: code.trim() };
}

function stripStackLines(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*at\s+/.test(line)) break;
    kept.push(line);
  }
  return kept.join(' ').trim();
}

function tryParseBalancedEmbeddedJson(
  text: string
): { error?: unknown; message?: unknown; code?: unknown } | null {
  const start = text.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as { error?: unknown; message?: unknown; code?: unknown };
          }
          return null;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function hasUnsafeOrSensitiveText(text: string): boolean {
  return (
    STACK_TRACE_PATTERN.test(text) ||
    INTERNAL_OR_SENSITIVE_PATTERN.test(text) ||
    TOKEN_OR_CREDENTIAL_PATTERN.test(text) ||
    POSIX_OR_WINDOWS_PATH_PATTERN.test(text) ||
    PHONE_LIKE_PATTERN.test(text)
  );
}

function extractSafeErrorText(err: unknown): {
  extracted: string;
  safeCode: string | undefined;
  unsafeOrInternal: boolean;
} {
  const { raw, code: directCode } = extractRawErrorMessageAndCode(err);
  let extracted = raw;
  let rawCode = directCode;
  let unsafeOrInternal = false;

  if (extracted && STACK_TRACE_PATTERN.test(extracted)) {
    unsafeOrInternal = true;
  }

  if (extracted.startsWith('{') || EMBEDDED_JSON_OBJECT_PATTERN.test(extracted)) {
    const parsed = tryParseBalancedEmbeddedJson(extracted);
    if (parsed) {
      if (typeof parsed.code === 'string' && !rawCode) {
        rawCode = parsed.code.trim();
      }
      if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
        extracted = parsed.error.trim();
      } else if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
        extracted = parsed.message.trim();
      } else {
        extracted = '';
        unsafeOrInternal = true;
      }
    } else {
      extracted = '';
      unsafeOrInternal = true;
    }
  }

  if (extracted) {
    if (STACK_TRACE_PATTERN.test(extracted)) {
      unsafeOrInternal = true;
    }
    extracted = stripStackLines(extracted);
  }

  if (!extracted || extracted.startsWith('{') || EMBEDDED_JSON_OBJECT_PATTERN.test(extracted)) {
    unsafeOrInternal = true;
    extracted = '';
  }

  if (extracted && hasUnsafeOrSensitiveText(extracted)) {
    unsafeOrInternal = true;
  }

  const safeCode = sanitizeDiagnosticCode(rawCode);
  return { extracted, safeCode, unsafeOrInternal };
}

function formatSafeDailyPlanLimitMessage(
  err: unknown,
  extracted: string,
  unsafeOrInternal: boolean
): string | null {
  if (err instanceof DailyPlanRemovedLimitError) {
    if (
      SAFE_ID_PATTERN.test(err.dailyPlanId) &&
      Number.isFinite(err.markerCount) &&
      Number.isFinite(err.maxAllowed)
    ) {
      return `Daily plan "${err.dailyPlanId}" has ${err.markerCount} removed task markers, exceeding the ${err.maxAllowed}-item Firestore array limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.`;
    }
    return SAFE_DAILY_PLAN_LIMIT_FALLBACK;
  }

  const match = extracted.match(DAILY_PLAN_LIMIT_MESSAGE_PATTERN);
  if (!match) {
    return null;
  }

  const [, rawPlanId, countStr, maxStr] = match;
  if (
    !unsafeOrInternal &&
    SAFE_ID_PATTERN.test(rawPlanId) &&
    !EMAIL_PATTERN.test(extracted)
  ) {
    return `Daily plan "${rawPlanId}" has ${countStr} removed task markers, exceeding the ${maxStr}-item Firestore array limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.`;
  }

  return `A daily plan has ${countStr} removed task markers, exceeding the ${maxStr}-item Firestore array limit. Re-add tasks or reset this planner before syncing so deletion history is not lost.`;
}

function buildSafeClassificationCorpus(
  safeCode: string | undefined,
  extracted: string,
  unsafeOrInternal: boolean
): string {
  const safePart = unsafeOrInternal ? '' : extracted;
  return `${safeCode || ''} ${safePart}`.trim().toLowerCase();
}

export function formatSyncErrorMessage(err: unknown): string {
  const { extracted, safeCode, unsafeOrInternal } = extractSafeErrorText(err);

  const markerLimitMsg = formatSafeDailyPlanLimitMessage(err, extracted, unsafeOrInternal);
  if (markerLimitMsg) {
    return markerLimitMsg;
  }

  const lower = buildSafeClassificationCorpus(safeCode, extracted, unsafeOrInternal);
  if (!lower) {
    return DEFAULT_SYNC_ERROR_MESSAGE;
  }

  if (
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return 'Offline: changes saved locally and will sync automatically when reconnected.';
  }
  if (
    lower.includes('permission') ||
    lower.includes('insufficient permissions') ||
    lower.includes('permission-denied')
  ) {
    return 'Sync permission rejected. Please verify your signed-in account and email status.';
  }
  if (
    lower.includes('deadline-exceeded') ||
    lower.includes('aborted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('too-many-requests') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('quota') ||
    lower.includes('internal-error') ||
    lower.includes('temporary service issue')
  ) {
    return 'Cloud sync was interrupted by a temporary service issue. Changes are saved locally and can be retried.';
  }

  // Never expose arbitrary uncategorized error strings, PII, JSON, or internals
  return DEFAULT_SYNC_ERROR_MESSAGE;
}

export function formatAccountDeletionErrorMessage(err: unknown): string {
  const { extracted, safeCode, unsafeOrInternal } = extractSafeErrorText(err);
  const lower = buildSafeClassificationCorpus(safeCode, extracted, unsafeOrInternal);
  if (!lower) {
    return DEFAULT_DELETION_ERROR_MESSAGE;
  }

  if (
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return 'Account deletion failed because you appear to be offline. Existing data was preserved; reconnect and try again.';
  }
  if (
    lower.includes('requires-recent-login') ||
    lower.includes('recent login') ||
    lower.includes('reauthenticate')
  ) {
    return 'Recent sign-in required to delete your account. Please sign out, sign back in, and try again.';
  }
  if (
    lower.includes('permission') ||
    lower.includes('insufficient permissions') ||
    lower.includes('permission-denied')
  ) {
    return 'Account deletion permission was rejected. Please verify your signed-in account and email status, then try again.';
  }
  if (
    lower.includes('deadline-exceeded') ||
    lower.includes('aborted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('too-many-requests') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('quota') ||
    lower.includes('internal-error') ||
    lower.includes('internal') ||
    lower.includes('retry')
  ) {
    return 'Account deletion could not be completed due to a temporary service issue. Existing data was preserved; please try again.';
  }

  return DEFAULT_DELETION_ERROR_MESSAGE;
}

export function redactFirestorePath(path: string | null): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (/[\r\n\t\0]/.test(trimmed)) return '[redacted-path]';

  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.some((seg) => seg === '.' || seg === '..' || /\s/.test(seg))) {
    return '[redacted-path]';
  }

  if (parts.length === 2 && parts[0] === 'test' && parts[1] === 'connection') {
    return 'test/connection';
  }

  if (parts[0] === 'users') {
    if (parts.length === 2) {
      return 'users/[redacted]';
    }
    if (parts.length === 3) {
      if (parts[2] === 'batch') return 'users/[redacted]/batch';
      if (KNOWN_FIRESTORE_SUBCOLLECTIONS.has(parts[2])) {
        return `users/[redacted]/${parts[2]}`;
      }
      return '[redacted-path]';
    }
    if (parts.length === 4 && KNOWN_FIRESTORE_SUBCOLLECTIONS.has(parts[2])) {
      return `users/[redacted]/${parts[2]}/[redacted]`;
    }
  }

  return '[redacted-path]';
}

function classifyDiagnosticCategory(
  err: unknown,
  safeCode: string | undefined,
  extracted: string,
  unsafeOrInternal: boolean
): RedactedFirestoreErrorInfo['category'] {
  if (err instanceof DailyPlanRemovedLimitError || DAILY_PLAN_LIMIT_MESSAGE_PATTERN.test(extracted)) {
    return 'marker_limit';
  }
  const lower = buildSafeClassificationCorpus(safeCode, extracted, unsafeOrInternal);
  if (!lower) {
    return 'error';
  }
  if (
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return 'offline';
  }
  if (
    lower.includes('permission') ||
    lower.includes('insufficient permissions') ||
    lower.includes('permission-denied')
  ) {
    return 'permission';
  }
  if (lower.includes('unauthenticated') || lower.includes('requires-recent-login')) {
    return 'unauthenticated';
  }
  if (
    lower.includes('deadline-exceeded') ||
    lower.includes('aborted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('too-many-requests') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('quota')
  ) {
    return 'timeout_or_quota';
  }
  return 'error';
}

export function buildRedactedFirestoreDiagnostic(params: {
  error: unknown;
  operationType: string;
  path: string | null;
  authenticated: boolean;
}): RedactedFirestoreErrorInfo {
  const { error, operationType, path, authenticated } = params;
  const { extracted, safeCode, unsafeOrInternal } = extractSafeErrorText(error);
  const category = classifyDiagnosticCategory(error, safeCode, extracted, unsafeOrInternal);
  const redactedPath = redactFirestorePath(path);
  const safeOperationType = sanitizeDiagnosticOperationType(operationType);

  let safeError: string;
  const markerLimitMsg = formatSafeDailyPlanLimitMessage(error, extracted, unsafeOrInternal);
  if (markerLimitMsg) {
    safeError = markerLimitMsg;
  } else if (category === 'offline') {
    safeError = 'Client offline or network unavailable.';
  } else if (category === 'permission') {
    safeError = 'Missing or insufficient permissions.';
  } else if (category === 'unauthenticated') {
    safeError = 'Authentication required or session expired.';
  } else if (category === 'timeout_or_quota') {
    safeError = 'Firestore operation interrupted by timeout or quota limit.';
  } else {
    safeError = 'Firestore operation failed.';
  }

  return {
    error: safeError,
    ...(safeCode ? { code: safeCode } : {}),
    category,
    operationType: safeOperationType,
    path: redactedPath,
    authenticated: Boolean(authenticated),
  };
}

export function isForceSyncSessionReady(params: {
  uid: string | null | undefined;
  isSessionCurrent: boolean;
  needsInitialCloudLoad: boolean;
  cloudReadyUid: string | null;
}): boolean {
  const { uid, isSessionCurrent, needsInitialCloudLoad, cloudReadyUid } = params;
  return Boolean(uid && isSessionCurrent && !needsInitialCloudLoad && cloudReadyUid === uid);
}

export function resolveForceSyncOutcome(params: {
  outcome: 'synced' | 'error' | 'aborted';
  postSyncStatus: 'synced' | 'syncing' | null;
  errorMessage: string | null;
  abortedReason?: ForceCloudSyncAbortedReason;
}): ForceCloudSyncResult {
  const { outcome, postSyncStatus, errorMessage, abortedReason } = params;
  if (outcome === 'error') {
    return {
      status: 'error',
      error: errorMessage || DEFAULT_SYNC_ERROR_MESSAGE,
    };
  }
  if (outcome === 'synced') {
    if (postSyncStatus === 'synced') {
      return { status: 'synced' };
    }
    if (postSyncStatus === 'syncing') {
      return { status: 'pending' };
    }
  }
  return {
    status: 'aborted',
    ...(abortedReason ? { reason: abortedReason } : {}),
  };
}

export function mapForceSyncResultToFeedback(
  result: ForceCloudSyncResult
): ManualSyncFeedbackState {
  if (result.status === 'synced') {
    return {
      kind: 'success',
      tone: 'success',
      message: 'Synced workspace to Cloud Firestore.',
    };
  }
  if (result.status === 'pending') {
    return {
      kind: 'pending',
      tone: 'warning',
      message:
        'The submitted snapshot synced to Cloud Firestore, while additional pending local work still awaits sync.',
    };
  }
  if (result.status === 'error') {
    return {
      kind: 'error',
      tone: 'error',
      message: formatSyncErrorMessage(result.error),
    };
  }
  if (result.reason === 'not_ready') {
    return {
      kind: 'aborted',
      tone: 'warning',
      message:
        'Cloud sync is not ready yet because initial cloud hydration has not completed. Pending local work was preserved; please try again once connected.',
    };
  }
  return {
    kind: 'aborted',
    tone: 'warning',
    message: 'Cloud sync did not complete. Please verify your session and try again.',
  };
}

export async function runManualSyncWithGuard(params: {
  inFlightRef: { current: boolean };
  forceCloudSync: () => Promise<ForceCloudSyncResult>;
  onStart?: () => void;
  onFeedback: (feedback: ManualSyncFeedbackState) => void;
  onFinish?: () => void;
}): Promise<{ ran: boolean; feedback?: ManualSyncFeedbackState }> {
  const { inFlightRef, forceCloudSync, onStart, onFeedback, onFinish } = params;
  if (inFlightRef.current) {
    return { ran: false };
  }
  inFlightRef.current = true;
  onStart?.();
  try {
    const result = await forceCloudSync();
    const feedback = mapForceSyncResultToFeedback(result);
    onFeedback(feedback);
    return { ran: true, feedback };
  } catch (err) {
    const feedback: ManualSyncFeedbackState = {
      kind: 'error',
      tone: 'error',
      message: formatSyncErrorMessage(err),
    };
    onFeedback(feedback);
    return { ran: true, feedback };
  } finally {
    inFlightRef.current = false;
    onFinish?.();
  }
}
